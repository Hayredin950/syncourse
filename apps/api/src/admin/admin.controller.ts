import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, ValidateNested, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminService, type AdminBatchField, type AdminBatchMode, type AdminBatchSnapshot } from './admin.service';
import { AdminAuditInterceptor } from './admin-audit.interceptor';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { Public } from '../common/public.decorator';
import { StaffGuard } from '../common/staff.guard';
import { secretsMatch } from '../common/secure-compare';

class ModerationReasonDto {
  @IsOptional()
  @IsString()
  reason?: string;
}

class AdminLessonDto {
  /** Existing lesson id, so an edit can update that row in place. */
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  title: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsNumber()
  durationSec?: number;

  @IsOptional()
  @IsString()
  videoUrl?: string;

  @IsOptional()
  @IsBoolean()
  isPreview?: boolean;

  @IsOptional()
  @IsString()
  fileUrl?: string;

  @IsOptional()
  @IsString()
  fileLabel?: string;

  @IsOptional()
  @IsNumber()
  fileSizeMb?: number;
}

class AdminSectionDto {
  /** Existing section id, so an edit can update that row in place. */
  @IsOptional()
  @IsString()
  id?: string;

  @IsString()
  title: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdminLessonDto)
  lessons?: AdminLessonDto[];
}

class AdminCourseDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  categoryNames?: string[];

  @IsOptional()
  @IsString()
  levelName?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  lecturerNames?: string[];

  /** Deprecated — a client that predates co-teaching sends one name here. */
  @IsOptional()
  @IsString()
  lecturerName?: string;

  @IsOptional()
  @IsString()
  organizationName?: string;

  @IsOptional()
  @IsString()
  language?: string;

  @IsOptional()
  @IsNumber()
  originalPrice?: number;

  @IsOptional()
  @IsNumber()
  price?: number;

  @IsOptional()
  @IsBoolean()
  isPremium?: boolean;

  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @IsOptional()
  @IsString()
  contentType?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  audience?: string[];

  @IsOptional()
  @IsString()
  prerequisites?: string;

  @IsOptional()
  @IsString()
  thumbnailUrl?: string;

  @IsOptional()
  @IsString()
  bannerUrl?: string;

  @IsOptional()
  @IsString()
  previewVideoUrl?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdminSectionDto)
  sections?: AdminSectionDto[];
}

class UpdateCoverDto {
  @IsOptional()
  @IsString()
  thumbnailUrl?: string;

  @IsOptional()
  @IsString()
  bannerUrl?: string;
}

class QrScanDto {
  /** How many recently edited courses to inspect. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  /** Only courses edited in this many days (ignored when `slug` is set). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  sinceDays?: number;

  /** Skip this many rows, so a long backfill can page through everything. */
  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;

  /** Inspect one course instead of the recent window. */
  @IsOptional()
  @IsString()
  slug?: string;
}

class AdminLecturerDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  @IsOptional()
  @IsString()
  photoUrl?: string;
}

class AdminPublisherDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  orgType?: string; // university | company | publisher

  @IsOptional()
  @IsString()
  logoUrl?: string;

  @IsOptional()
  @IsString()
  description?: string;
}

class AdminCategoryDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  icon?: string;

  @IsOptional()
  @IsNumber()
  sortOrder?: number;

  /** Readers only see the shelf when this is true; staff always do. */
  @IsOptional()
  @IsBoolean()
  visible?: boolean;
}

class AdminPaymentActionDto {
  @IsString()
  status: 'approved' | 'rejected';

  /** Required in practice for a rejection: the queue must say why. */
  @IsOptional()
  @IsString()
  reason?: string;
}

class AdminRedeemDto {
  @IsString()
  planName: string;

  @IsOptional()
  @IsInt()
  maxUses?: number;

  @IsOptional()
  @IsString()
  expiresAt?: string;

  @IsOptional()
  @IsString()
  code?: string;
}

class AdminResourceMediaDto {
  @IsOptional()
  @IsString()
  kind?: string;

  @IsOptional()
  @IsString()
  url?: string;

  @IsOptional()
  @IsString()
  fileName?: string;

  @IsOptional()
  @IsNumber()
  fileSizeMb?: number;

  @IsOptional()
  @IsString()
  caption?: string;
}

class AdminResourceDto {
  @IsOptional()
  @IsIn(['cheat-sheet', 'roadmap', 'note'])
  type?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  summary?: string;

  @IsOptional()
  @IsString()
  bodyMd?: string;

  @IsOptional()
  @IsString()
  coverUrl?: string;

  @IsOptional()
  @IsString()
  categoryName?: string;

  @IsOptional()
  @IsString()
  lecturerName?: string;

  @IsOptional()
  @IsString()
  organizationName?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsBoolean()
  isPremium?: boolean;

  @IsOptional()
  @IsBoolean()
  isFeatured?: boolean;

  @IsOptional()
  @IsString()
  sourceUrl?: string;

  @IsOptional()
  @IsInt()
  readMinutes?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AdminResourceMediaDto)
  media?: AdminResourceMediaDto[];
}

class AdminLegalDto {
  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  version?: string;

  @IsOptional()
  @IsString()
  bodyMd?: string;

  @IsOptional()
  @IsString()
  changeSummary?: string;

  @IsOptional()
  @IsBoolean()
  requiresAcceptance?: boolean;

  @IsOptional()
  @IsString()
  effectiveAt?: string;

  @IsOptional()
  @IsBoolean()
  minorEdit?: boolean;
}

/** Which Cloudinary bucket the browser is about to upload into. */
class SignUploadDto {
  @IsIn(['image', 'video', 'file'])
  kind: 'image' | 'video' | 'file';
}

class TelegramMediaDto {
  /** A t.me message link whose photo/document should be mirrored. */
  @IsString()
  link: string;
}

class TelegramLinkDto {
  @IsString()
  url: string;
}

class TelegramImportDto {
  @IsString()
  channel: string;

  @IsInt()
  from: number;

  @IsInt()
  to: number;
}

class GuardScanDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10)
  limit?: number;

  @IsOptional()
  @IsBoolean()
  clean?: boolean;
}

class GuardReviewDto {
  @IsIn(['course', 'resource'])
  kind: 'course' | 'resource';

  @IsString()
  id: string;

  @IsIn(['remove', 'keep', 'replace'])
  action: 'remove' | 'keep' | 'replace';

  /** Exact archive entries to remove; defaults to the recorded findings. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  entries?: string[];
}

class BroadcastDto {
  @IsString()
  text: string;
}

/**
 * A button the bot shows. `requireJoin` is the gate; the service validates the
 * URL/kind pairing, so this DTO only enforces the shape a bad request can break.
 */
class AdminBotLinkDto {
  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsString()
  url?: string;

  @IsOptional()
  @IsIn(['telegram', 'external', 'internal'])
  kind?: string;

  @IsOptional()
  @IsIn(['join', 'view', 'open'])
  action?: string;

  @IsOptional()
  @IsString()
  chatRef?: string | null;

  @IsOptional()
  @IsBoolean()
  requireJoin?: boolean;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  position?: number;
}

class AdminSupportSettingsDto {
  @IsOptional()
  @IsString()
  email?: string;

  @IsOptional()
  @IsString()
  telegram?: string;

  @IsOptional()
  @IsString()
  groupUrl?: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsOptional()
  @IsString()
  whatsapp?: string;

  @IsOptional()
  @IsString()
  hours?: string;

  @IsOptional()
  @IsString()
  note?: string;
}

class AdminSupportReplyDto {
  @IsString()
  message: string;
}

class AdminSupportStatusDto {
  @IsIn(['open', 'answered', 'closed'])
  status: 'open' | 'answered' | 'closed';
}

class BatchApplyDto {
  @IsIn(['lecturer', 'organization', 'category', 'level', 'prerequisites', 'audience', 'tags', 'isPremium'])
  field: AdminBatchField;

  @IsOptional()
  @IsIn(['add', 'remove', 'replace'])
  mode?: AdminBatchMode;

  @IsString()
  value: string;

  @IsArray()
  @IsString({ each: true })
  courseIds: string[];
}

class AdminPlanPricingDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  priceEtb?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000)
  priceUsd?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  weeklyEtb?: number;

  @IsOptional()
  @IsBoolean()
  isBestValue?: boolean;
}

@Controller('admin')
@UseGuards(StaffGuard)
@UseInterceptors(AdminAuditInterceptor)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.admin.stats(user.id);
  }

  /** The console's own audit trail — who changed what, newest first. */
  @Get('audit')
  audit(
    @CurrentUser() user: AuthUser,
    @Query('take') take?: string,
    @Query('q') q?: string,
  ) {
    return this.admin.auditLog(user.id, { take: take ? Number(take) : undefined, q });
  }

  @Get('activity')
  activity(@CurrentUser() user: AuthUser) {
    return this.admin.activity(user.id);
  }

  @Get('courses')
  list(@CurrentUser() user: AuthUser) {
    return this.admin.listCourses(user.id);
  }

  @Get('courses/:slug')
  get(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.getCourse(user.id, slug);
  }

  @Post('courses')
  create(@CurrentUser() user: AuthUser, @Body() dto: AdminCourseDto) {
    return this.admin.createCourse(user.id, dto);
  }

  /** Staff-only. Send one "New on Syncourse" bell notification to every reader. */
  @Post('courses/:slug/announce')
  announce(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.announceCourse(user.id, slug);
  }

  /** Staff-only. Post and pin the channel's "How this channel works" guide. */
  @Post('channel/welcome')
  channelWelcome(@CurrentUser() user: AuthUser) {
    return this.admin.publishChannelWelcome(user.id);
  }

  /** Staff-only. Post or refresh the pinned A–Z course index. */
  @Post('channel/index')
  channelIndex(@CurrentUser() user: AuthUser) {
    return this.admin.publishChannelIndex(user.id);
  }

  /** Staff-only. Post a settled pack to the public channel. */
  @Post('courses/:slug/channel')
  publishToChannel(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.publishCourseToChannel(user.id, slug);
  }

  @Patch('courses/:slug')
  update(@CurrentUser() user: AuthUser, @Param('slug') slug: string, @Body() dto: AdminCourseDto) {
    return this.admin.updateCourse(user.id, slug, dto);
  }

  @Delete('courses/:slug')
  remove(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.deleteCourse(user.id, slug);
  }

  /** Staff-only. Attach a Cloudinary (or any https) image URL as the course cover. */
  @Post('courses/:slug/cover')
  updateCover(@CurrentUser() user: AuthUser, @Param('slug') slug: string, @Body() dto: UpdateCoverDto) {
    return this.admin.updateCourseCover(user.id, slug, dto);
  }

  /** Staff-only. Repaint leaked Telegram QRs on recent course covers. */
  @Post('media/qr/scan')
  scanCovers(@CurrentUser() user: AuthUser, @Body() dto: QrScanDto) {
    return this.admin.scanCourseCovers(user.id, dto);
  }

  /**
   * The scheduled variant. The QR guard also runs on every upload and every
   * cover save; this catches images that arrived before the guard existed.
   * Uses the same shared secret as the content guard.
   */
  @Public()
  @Post('media/qr/scan/cron')
  @HttpCode(HttpStatus.OK)
  scanCoversCron(@Headers('x-scan-secret') secret?: string, @Body() body?: QrScanDto) {
    if (!secretsMatch(secret, process.env.TELEGRAM_SCAN_SECRET)) {
      throw new ForbiddenException('invalid scan secret');
    }
    return this.admin.scanCourseCovers(null, body ?? {});
  }

  // --- Batch editing ---

  @Get('batch/options')
  batchOptions(@CurrentUser() user: AuthUser) {
    return this.admin.batchOptions(user.id);
  }

  @Post('batch/apply')
  batchApply(@CurrentUser() user: AuthUser, @Body() dto: BatchApplyDto) {
    return this.admin.batchApply(user.id, dto);
  }

  @Post('batch/revert')
  batchRevert(@CurrentUser() user: AuthUser, @Body() body: { snapshot: AdminBatchSnapshot }) {
    return this.admin.batchRevert(user.id, body.snapshot);
  }

  /** Staff-only. All users with admin/plan metadata — powers the Users tab. */
  @Get('users')
  listUsers(@CurrentUser() user: AuthUser) {
    return this.admin.listUsers(user.id);
  }

  /** Staff-only. Full profile: status, Premium source, purchases, history. */
  @Get('users/:id')
  userProfile(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.userProfile(user.id, id);
  }

  /** Staff-only. Stop or restore a Premium pass (reason required to stop). */
  @Post('users/:id/premium/revoke')
  revokePremium(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ModerationReasonDto,
  ) {
    return this.admin.revokePremium(user.id, id, body);
  }

  @Post('users/:id/premium/restore')
  restorePremium(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ModerationReasonDto,
  ) {
    return this.admin.restorePremium(user.id, id, body);
  }

  /** Staff-only. Temporary account lock; the history and purchases stay. */
  @Post('users/:id/suspend')
  suspendUser(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ModerationReasonDto,
  ) {
    return this.admin.suspendUser(user.id, id, body);
  }

  @Post('users/:id/restore-suspension')
  restoreSuspendedUser(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.restoreSuspendedUser(user.id, id);
  }

  /** Staff-only. Ban until lifted. Existing sessions are ended immediately. */
  @Post('users/:id/ban')
  banUser(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: ModerationReasonDto,
  ) {
    return this.admin.banUser(user.id, id, body);
  }

  @Post('users/:id/unban')
  unbanUser(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.unbanUser(user.id, id);
  }

  /** Staff-only. Promote or demote a user to/from staff (admins can't demote themselves). */
  @Patch('users/:id/role')
  setUserRole(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: { isStaff: boolean },
  ) {
    return this.admin.setUserRole(user.id, id, body);
  }

  // --- Reviews moderation ---

  @Get('reviews')
  listReviews(@CurrentUser() user: AuthUser) {
    return this.admin.listReviews(user.id);
  }

  @Delete('reviews/:id')
  removeReview(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.removeReview(user.id, id);
  }

  // --- Payments queue ---

  @Get('payments')
  listPayments(@CurrentUser() user: AuthUser) {
    return this.admin.listPayments(user.id);
  }

  @Patch('payments/:id')
  reviewPayment(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminPaymentActionDto,
  ) {
    return this.admin.reviewPayment(user.id, id, dto.status, dto.reason);
  }

  // --- Course sales queue ---

  @Get('course-orders')
  listCourseOrders(@CurrentUser() user: AuthUser) {
    return this.admin.listCourseOrders(user.id);
  }

  @Patch('course-orders/:id')
  reviewCourseOrder(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminPaymentActionDto,
  ) {
    return this.admin.reviewCourseOrder(user.id, id, dto.status, dto.reason);
  }

  // --- Premium pricing ---

  @Get('plan-pricing')
  planPricing(@CurrentUser() user: AuthUser) {
    return this.admin.planPricing(user.id);
  }

  @Patch('plan-pricing/:planId')
  updatePlanPricing(
    @CurrentUser() user: AuthUser,
    @Param('planId') planId: string,
    @Body() dto: AdminPlanPricingDto,
  ) {
    return this.admin.updatePlanPricing(user.id, planId, dto);
  }

  @Post('plan-pricing/:planId/reset')
  resetPlanPricing(@CurrentUser() user: AuthUser, @Param('planId') planId: string) {
    return this.admin.resetPlanPricing(user.id, planId);
  }

  // --- Gift passes ---

  @Get('redeem-codes')
  listRedeemCodes(@CurrentUser() user: AuthUser) {
    return this.admin.listRedeemCodes(user.id);
  }

  @Post('redeem-codes')
  createRedeemCode(@CurrentUser() user: AuthUser, @Body() dto: AdminRedeemDto) {
    return this.admin.createRedeemCode(user.id, dto);
  }

  @Delete('redeem-codes/:id')
  deleteRedeemCode(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.deleteRedeemCode(user.id, id);
  }

  // --- Lecturers / Publishers / Categories management ---

  @Get('lecturers')
  listLecturers(@CurrentUser() user: AuthUser) {
    return this.admin.listLecturers(user.id);
  }

  @Post('lecturers')
  createLecturer(@CurrentUser() user: AuthUser, @Body() dto: AdminLecturerDto) {
    return this.admin.createLecturer(user.id, dto);
  }

  @Patch('lecturers/:id')
  updateLecturer(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminLecturerDto,
  ) {
    return this.admin.updateLecturer(user.id, id, dto);
  }

  @Delete('lecturers/:id')
  removeLecturer(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.removeLecturer(user.id, id);
  }

  @Get('publishers')
  listPublishers(@CurrentUser() user: AuthUser) {
    return this.admin.listPublishers(user.id);
  }

  @Post('publishers')
  createPublisher(@CurrentUser() user: AuthUser, @Body() dto: AdminPublisherDto) {
    return this.admin.createPublisher(user.id, dto);
  }

  @Patch('publishers/:id')
  updatePublisher(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminPublisherDto,
  ) {
    return this.admin.updatePublisher(user.id, id, dto);
  }

  @Delete('publishers/:id')
  removePublisher(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.removePublisher(user.id, id);
  }

  @Get('categories')
  listCategories(@CurrentUser() user: AuthUser) {
    return this.admin.listCategories(user.id);
  }

  @Post('categories')
  createCategory(@CurrentUser() user: AuthUser, @Body() dto: AdminCategoryDto) {
    return this.admin.createCategory(user.id, dto);
  }

  @Patch('categories/:id')
  updateCategory(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminCategoryDto,
  ) {
    return this.admin.updateCategory(user.id, id, dto);
  }

  @Delete('categories/:id')
  removeCategory(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.removeCategory(user.id, id);
  }

  // -----------------------------------------------------------------
  // Resources — cheat-sheets, roadmaps, notes
  // -----------------------------------------------------------------

  @Get('resources')
  listResources(@CurrentUser() user: AuthUser) {
    return this.admin.listResources(user.id);
  }

  @Get('resources/:slug')
  getResource(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.getResource(user.id, slug);
  }

  @Post('resources')
  createResource(@CurrentUser() user: AuthUser, @Body() dto: AdminResourceDto) {
    return this.admin.createResource(user.id, dto);
  }

  @Patch('resources/:slug')
  updateResource(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() dto: AdminResourceDto,
  ) {
    return this.admin.updateResource(user.id, slug, dto);
  }

  /** Soft delete, and the same call restores it. */
  @Delete('resources/:slug')
  removeResource(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.deleteResource(user.id, slug);
  }

  @Get('legal')
  listLegal(@CurrentUser() user: AuthUser) {
    return this.admin.listLegal(user.id);
  }

  @Post('legal')
  createLegal(@CurrentUser() user: AuthUser, @Body() dto: AdminLegalDto) {
    return this.admin.createLegal(user.id, dto);
  }

  @Patch('legal/:type')
  updateLegal(
    @CurrentUser() user: AuthUser,
    @Param('type') type: string,
    @Body() dto: AdminLegalDto,
  ) {
    return this.admin.updateLegal(user.id, type, dto);
  }

  // -----------------------------------------------------------------
  // Direct uploads
  // -----------------------------------------------------------------

  /**
   * Staff-only. Signature for a browser-to-Cloudinary upload, so a video or a
   * lesson attachment never has to fit through this API's 15 MB JSON body.
   */
  @Post('uploads/sign')
  signUpload(@CurrentUser() user: AuthUser, @Body() dto: SignUploadDto) {
    return this.admin.signUpload(user.id, dto.kind);
  }

  /**
   * Staff-only. Mirror the media at a pasted t.me link into Cloudinary, so the
   * upload field can accept a Telegram link instead of a local file.
   */
  @Post('uploads/telegram')
  importTelegramMedia(@CurrentUser() user: AuthUser, @Body() dto: TelegramMediaDto) {
    return this.admin.importTelegramMedia(user.id, dto.link);
  }

  // -----------------------------------------------------------------
  // Telegram — the bot's file commands, from the console
  // -----------------------------------------------------------------

  /** Staff-only. Bot health, this operator's pairing state and the connect link. */
  @Get('telegram')
  telegram(@CurrentUser() user: AuthUser) {
    return this.admin.telegramConsole(user.id);
  }

  /** Staff-only. Vault coverage + content-guard findings. */
  @Get('telegram/guard')
  guard(@CurrentUser() user: AuthUser) {
    return this.admin.guardSummary(user.id);
  }

  /** Staff-only. Inspect the next files, optionally rewriting flagged ZIPs. */
  @Post('telegram/guard/scan')
  guardScan(@CurrentUser() user: AuthUser, @Body() dto: GuardScanDto) {
    return this.admin.guardScan(user.id, dto);
  }

  /**
   * Staff-only. Vault + scan, publish settled packs, and dispatch the large
   * worker in one click. Use when a fresh upload must go live immediately.
   */
  @Post('pipeline/run')
  runPipeline(@CurrentUser() user: AuthUser) {
    return this.admin.runPipeline(user.id);
  }

  /** Staff-only. Apply an operator's choice on a row in the review list. */
  @Post('telegram/guard/review')
  guardReview(@CurrentUser() user: AuthUser, @Body() dto: GuardReviewDto) {
    return this.admin.guardReview(user.id, dto);
  }

  /** Staff-only. `/broadcast` — reaches accounts that completed pairing. */
  @Post('telegram/broadcast')
  broadcast(@CurrentUser() user: AuthUser, @Body() dto: BroadcastDto) {
    return this.admin.broadcastTelegram(user.id, dto.text);
  }

  /** Staff-only. The files attached to a course, grouped into modules. */
  @Get('courses/:slug/telegram')
  courseFiles(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.courseTelegramFiles(user.id, slug);
  }

  /** Staff-only. `/link <t.me link>` — attach one file by its message link. */
  @Post('courses/:slug/telegram/link')
  linkFile(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() dto: TelegramLinkDto,
  ) {
    return this.admin.attachTelegramLink(user.id, slug, dto.url);
  }

  /** Staff-only. Attach whatever the operator last forwarded to the bot. */
  @Post('courses/:slug/telegram/forwarded')
  linkForwarded(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.attachForwardedFile(user.id, slug);
  }

  /** Staff-only. `/import <channel> <from>-<to>` — bulk attach a message range. */
  @Post('courses/:slug/telegram/import')
  importFiles(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Body() dto: TelegramImportDto,
  ) {
    return this.admin.importTelegramRange(user.id, slug, dto);
  }

  /** Staff-only. Send the course's files to the operator's own DM. */
  @Post('courses/:slug/telegram/test')
  testDelivery(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.testTelegramDelivery(user.id, slug);
  }

  /** Staff-only. Detach every file from the course. */
  @Delete('courses/:slug/telegram')
  unlinkAll(@CurrentUser() user: AuthUser, @Param('slug') slug: string) {
    return this.admin.removeTelegramFile(user.id, slug);
  }

  /** Staff-only. Detach one file. */
  @Delete('courses/:slug/telegram/:linkId')
  unlinkOne(
    @CurrentUser() user: AuthUser,
    @Param('slug') slug: string,
    @Param('linkId') linkId: string,
  ) {
    return this.admin.removeTelegramFile(user.id, slug, linkId);
  }

  // -----------------------------------------------------------------
  // Bot links — buttons the bot shows, and the join-before-use gate
  // -----------------------------------------------------------------

  /** Staff-only. Every bot button, in display order. */
  @Get('bot-links')
  botLinks(@CurrentUser() user: AuthUser) {
    return this.admin.listBotLinks(user.id);
  }

  /** Staff-only. Whether the bot can verify each required link's membership. */
  @Get('bot-links/health')
  botLinksHealth(@CurrentUser() user: AuthUser) {
    return this.admin.botLinksHealth(user.id);
  }

  /** Staff-only. Add a channel, group, site link or external URL. */
  @Post('bot-links')
  createBotLink(@CurrentUser() user: AuthUser, @Body() dto: AdminBotLinkDto) {
    return this.admin.createBotLink(user.id, dto);
  }

  /** Staff-only. Rename, retarget, reorder or gate an existing link. */
  @Patch('bot-links/:id')
  updateBotLink(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminBotLinkDto,
  ) {
    return this.admin.updateBotLink(user.id, id, dto);
  }

  @Delete('bot-links/:id')
  deleteBotLink(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.deleteBotLink(user.id, id);
  }

  // -----------------------------------------------------------------
  // Support — contact card + ticket inbox
  // -----------------------------------------------------------------

  /** Staff-only. The operator-editable contact card. */
  @Get('support/settings')
  supportSettings(@CurrentUser() user: AuthUser) {
    return this.admin.getSupportSettings(user.id);
  }

  /** Staff-only. Change any contact method; the web and bot read it live. */
  @Patch('support/settings')
  updateSupportSettings(@CurrentUser() user: AuthUser, @Body() dto: AdminSupportSettingsDto) {
    return this.admin.updateSupportSettings(user.id, dto);
  }

  /** Staff-only. Open/answered/closed ticket queue. */
  @Get('support/tickets')
  supportTickets(@CurrentUser() user: AuthUser, @Query('status') status?: string) {
    return this.admin.listSupportTickets(user.id, status);
  }

  /** Staff-only. Counts for the nav badge. */
  @Get('support/counts')
  supportCounts(@CurrentUser() user: AuthUser) {
    return this.admin.supportCounts(user.id);
  }

  /** Staff-only. One thread with every message. */
  @Get('support/tickets/:id')
  supportTicket(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.admin.getSupportTicket(user.id, id);
  }

  /** Staff-only. Answer in the thread; delivered to Telegram when linked. */
  @Post('support/tickets/:id/reply')
  replySupportTicket(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminSupportReplyDto,
  ) {
    return this.admin.replySupportTicket(user.id, id, dto.message);
  }

  /** Staff-only. Close or re-open a thread. */
  @Patch('support/tickets/:id')
  setSupportStatus(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AdminSupportStatusDto,
  ) {
    return this.admin.setSupportTicketStatus(user.id, id, dto.status);
  }
}
