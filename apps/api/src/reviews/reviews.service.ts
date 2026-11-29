import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { combineRating } from './rating';

@Injectable()
export class ReviewsService {
  constructor(private readonly prisma: PrismaService) {}

  async rate(userId: string, courseIdOrSlug: string, stars: number) {
    if (stars < 1 || stars > 5) throw new BadRequestException('Rating must be between 1 and 5');
    const course = await this.findCourse(courseIdOrSlug);
    if (!course) throw new NotFoundException('Course not found');
    const courseId = course.id;

    const existing = await this.prisma.rating.findUnique({
      where: { userId_courseId: { userId, courseId } },
    });
    if (existing) {
      await this.prisma.rating.update({
        where: { id: existing.id },
        data: { stars },
      });
    } else {
      await this.prisma.rating.create({ data: { userId, courseId, stars } });
    }

    // The post's own rating is the baseline. Local stars are appended to it so
    // one learner's vote moves a 4.5 / 1,646 course to 4.5 / 1,647 instead of
    // replacing it with 5.0 / 1.
    const agg = await this.prisma.rating.aggregate({
      where: { courseId },
      _count: true,
      _sum: { stars: true },
    });
    const combined = combineRating({
      baseAvg: course.baseRatingAvg,
      baseCount: course.baseRatingCount,
      localCount: agg._count,
      localSum: agg._sum.stars ?? 0,
    });
    await this.prisma.course.update({
      where: { id: courseId },
      data: {
        ratingAvg: combined.avg,
        ratingCount: combined.count,
      },
    });
    return { rated: true, stars, ratingAvg: combined.avg, ratingCount: combined.count };
  }

  async postReview(userId: string, courseIdOrSlug: string, body: string, containsSpoilers: boolean, parentId?: string) {
    const course = await this.findCourse(courseIdOrSlug);
    if (!course) throw new NotFoundException('Course not found');
    const courseId = course.id;
    if (parentId) {
      const parent = await this.prisma.review.findUnique({ where: { id: parentId } });
      if (!parent) throw new NotFoundException('Parent review not found');
      if (parent.courseId !== courseId) throw new BadRequestException('That review belongs to another course');
      // Threads are one level deep. Allowing a reply to a reply made the list
      // render replies-to-replies that no client indents.
      if (parent.parentId) throw new BadRequestException('Reply to the main review instead');
      const duplicate = await this.prisma.review.findFirst({ where: { userId, parentId } });
      if (duplicate) throw new BadRequestException('You have already replied here');
    } else {
      // Postgres treats NULLs as distinct in a unique index, so a constraint on
      // (userId, courseId, parentId) would not stop a second top-level review.
      // Check it where the intent is unambiguous.
      const duplicate = await this.prisma.review.findFirst({
        where: { userId, courseId, parentId: null },
      });
      if (duplicate) {
        throw new BadRequestException('You already reviewed this course — edit your review instead');
      }
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    const review = await this.prisma.review
      .create({ data: { userId, courseId, body, containsSpoilers, parentId } })
      .catch((err: unknown) => {
        // The checks above lose to two requests that land together; the partial
        // unique indexes on Review are the final word. Translate the violation
        // into the same sentence the check would have produced.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          throw new BadRequestException(
            parentId
              ? 'You have already replied here'
              : 'You already reviewed this course — edit your review instead',
          );
        }
        throw err;
      });
    // the client inserts this straight into the rendered list, so return the
    // same shape the course-detail endpoint does — otherwise the new card is
    // missing its stars and the reply body can't be shown until a reload
    const myRating = await this.prisma.rating.findUnique({
      where: { userId_courseId: { userId, courseId } },
      select: { stars: true },
    });
    return {
      id: review.id,
      userName: user?.name ?? 'Anonymous',
      userAvatar: user?.avatarUrl ?? null,
      isStaff: user?.isStaff ?? false,
      rating: myRating?.stars ?? 0,
      body: review.body,
      containsSpoilers: review.containsSpoilers,
      editedAt: review.editedAt,
      createdAt: review.createdAt,
      replyCount: 0,
      upvotes: review.upvotes,
      upvoted: false,
      // you wrote it, so the card it renders into gets its edit/delete controls
      mine: true,
      replies: [],
    };
  }

  /**
   * Edit a review or a reply. Only the author may change the words — staff can
   * remove something, but rewriting what someone else said under their name is
   * a different power and not one this endpoint grants.
   *
   * `editedAt` is stamped on every save so the card can say "edited": a review
   * that quietly changes after people have replied to it is how a thread stops
   * making sense.
   */
  async editReview(userId: string, reviewId: string, body: string, containsSpoilers?: boolean) {
    const review = await this.prisma.review.findUnique({ where: { id: reviewId } });
    if (!review) throw new NotFoundException('Review not found');
    if (review.userId !== userId) throw new ForbiddenException('You can only edit your own review');

    const text = body.trim();
    if (!text) throw new BadRequestException('A review needs some text');

    const updated = await this.prisma.review.update({
      where: { id: reviewId },
      data: {
        body: text,
        containsSpoilers: containsSpoilers ?? review.containsSpoilers,
        editedAt: new Date(),
      },
    });
    return {
      id: updated.id,
      body: updated.body,
      containsSpoilers: updated.containsSpoilers,
      editedAt: updated.editedAt,
    };
  }

  /**
   * Delete a review or a reply. The author can always remove their own; staff
   * can remove anyone's, which is the moderation path.
   *
   * Replies cascade (`onDelete: Cascade` on the self-relation), so deleting a
   * top-level review takes its thread with it. The reply count is returned so
   * the client knows how many cards vanished rather than guessing.
   *
   * `isStaff` is read from the database, not the token: the JWT payload carries
   * only id/email/username, so a staff claim in it would be nothing but a
   * client's word for it.
   */
  async deleteReview(userId: string, reviewId: string) {
    const [review, actor] = await Promise.all([
      this.prisma.review.findUnique({
        where: { id: reviewId },
        include: { _count: { select: { replies: true } } },
      }),
      this.prisma.user.findUnique({ where: { id: userId }, select: { isStaff: true } }),
    ]);
    if (!review) throw new NotFoundException('Review not found');
    if (review.userId !== userId && !actor?.isStaff) {
      throw new ForbiddenException('You can only delete your own review');
    }

    await this.prisma.review.delete({ where: { id: reviewId } });
    return { deleted: true, id: reviewId, repliesRemoved: review._count.replies };
  }

  async listReviews(
    courseIdOrSlug: string,
    sort: 'top' | 'newest' = 'newest',
    page = 1,
    userId?: string,
  ) {
    const course = await this.findCourse(courseIdOrSlug);
    if (!course) throw new NotFoundException('Course not found');
    const courseId = course.id;
    const take = 10;
    // `?page=abc` used to become NaN and reach Prisma as a negative/NaN skip,
    // turning a bad query string into a 500. Clamp like the other listings.
    const safePage = Number.isFinite(page) ? Math.max(Math.trunc(page), 1) : 1;
    const skip = (safePage - 1) * take;
    const where = { courseId, parentId: null };
    const [rows, total, myUpvotes, reviewRatings] = await Promise.all([
      this.prisma.review.findMany({
        where,
        orderBy:
          sort === 'top'
            ? [{ upvotes: 'desc' }, { createdAt: 'desc' }]
            : [{ createdAt: 'desc' }],
        skip,
        take,
        include: {
          user: { select: { name: true, username: true, avatarUrl: true, isStaff: true } },
          _count: { select: { replies: true } },
          replies: {
            orderBy: { createdAt: 'asc' },
            include: { user: { select: { name: true, username: true, avatarUrl: true, isStaff: true } } },
          },
        },
      }),
      this.prisma.review.count({ where }),
      // The public list used to omit the viewer's own state, so "Show all"
      // rendered cards whose upvote buttons looked untouched and whose edit
      // controls were missing. These two reads make the expanded list identical
      // to the preview the detail endpoint returns.
      userId
        ? this.prisma.reviewUpvote.findMany({
            where: { userId, review: { courseId } },
            select: { reviewId: true },
          })
        : Promise.resolve([]),
      this.prisma.rating.findMany({
        where: { courseId },
        select: { userId: true, stars: true },
      }),
    ]);
    const upvotedIds = new Set(myUpvotes.map((u) => u.reviewId));
    const ratingByUser = new Map(reviewRatings.map((r) => [r.userId, r.stars]));
    return {
      total,
      page: safePage,
      reviews: rows.map((r) => ({
        id: r.id,
        userName: r.user.name,
        username: r.user.username,
        userAvatar: r.user.avatarUrl,
        isStaff: r.user.isStaff,
        body: r.body,
        containsSpoilers: r.containsSpoilers,
        editedAt: r.editedAt,
        createdAt: r.createdAt,
        replyCount: r._count.replies,
        rating: ratingByUser.get(r.userId) ?? 0,
        upvotes: r.upvotes,
        upvoted: upvotedIds.has(r.id),
        mine: !!userId && r.userId === userId,
        // Replies carry the same state as the preview in the course detail
        // payload. Without upvotes/mine a reply loaded on page 2 lost its
        // Helpful count and its Edit/Delete controls.
        replies: r.replies.map((rep) => ({
          id: rep.id,
          userName: rep.user.name,
          username: rep.user.username,
          userAvatar: rep.user.avatarUrl,
          isStaff: rep.user.isStaff,
          rating: ratingByUser.get(rep.userId) ?? 0,
          body: rep.body,
          containsSpoilers: rep.containsSpoilers,
          editedAt: rep.editedAt,
          createdAt: rep.createdAt,
          replyCount: 0,
          upvotes: rep.upvotes,
          upvoted: upvotedIds.has(rep.id),
          mine: !!userId && rep.userId === userId,
        })),
      })),
    };
  }

  private async findCourse(idOrSlug: string) {
    return this.prisma.course.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
    });
  }
}
