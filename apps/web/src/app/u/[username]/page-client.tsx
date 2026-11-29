"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Bookmark, Download, Heart, Star, UserCheck, UserPlus } from "lucide-react";
import { get, post } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDate } from "@/lib/format";
import type { ProfileCourse, PublicProfile } from "@/lib/types";
import BackButton from "@/components/BackButton";
import { CoverImage } from "@/components/CoverImage";
import { MobileHeader } from "@/components/Nav";
import { SkEntityPage } from "@/components/Skeleton";

/**
 * `/u/<handle>` — the reader-facing half of the privacy switches on /me.
 *
 * The API omits a section the owner marked private, so the page never has to
 * decide who is allowed to see what. A missing section is shown as a short
 * "kept private" line, not as an empty shelf that looks like a failed load.
 */
export default function ProfilePage({ slug: slugProp }: { slug?: string }) {
  const params = useParams<{ username: string }>();
  const router = useRouter();
  const { token, user } = useAuth();
  const username = slugProp ?? params?.username ?? "";

  const [profile, setProfile] = useState<PublicProfile | null>(null);
  const [error, setError] = useState(false);
  const [following, setFollowing] = useState(false);
  const [followers, setFollowers] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!username) return;
    setError(false);
    get<PublicProfile>(`/users/u/${encodeURIComponent(username)}`)
      .then((p) => {
        setProfile(p);
        setFollowing(p.following);
        setFollowers(p.counts.followers);
      })
      .catch(() => setError(true));
  }, [username]);

  const toggleFollow = async () => {
    if (!profile) return;
    if (!token) {
      router.push(`/auth?next=${encodeURIComponent(`/u/${username}`)}`);
      return;
    }
    setBusy(true);
    try {
      const res = await post<{ following: boolean }>(`/users/${profile.id}/follow`, {});
      setFollowing(res.following);
      setFollowers((n) => Math.max(0, n + (res.following ? 1 : -1)));
    } catch {
      // The button keeps its previous state; a retry is one tap away.
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <main className="page">
        <MobileHeader title="Reader" />
        <BackButton fallback="/circles" />
        <div className="empty-state" style={{ padding: "48px 24px" }}>
          <div className="empty-icon">🧭</div>
          <h3 style={{ margin: "0 0 6px" }}>We can&apos;t find that reader</h3>
          <p>The handle may have changed, or the profile may no longer be public.</p>
          <Link href="/circles" className="btn" style={{ marginTop: 18 }}>
            Back to the community
          </Link>
        </div>
      </main>
    );
  }

  if (!profile) {
    return (
      <main className="page">
        <MobileHeader title="Reader" />
        <SkEntityPage label="Loading the profile" />
      </main>
    );
  }

  const s = profile.sections;
  const hidden = ["downloads", "reviews", "saved", "likes"].filter((k) => !(k in s));
  const empty =
    !s.downloads?.length && !s.reviews?.length && !s.saved?.length && !s.likes?.length;

  return (
    <main className="page">
      <MobileHeader title={profile.name} />
      <BackButton fallback="/circles" />

      <header className="profile-head" style={{ paddingTop: 18 }}>
        <div className="profile-row">
          <div className="avatar">
            {profile.name.charAt(0)}
            <CoverImage
              src={profile.avatarUrl}
              transform={{ width: 160, height: 160 }}
              alt={profile.name}
              eager
            />
          </div>
          <div style={{ minWidth: 0 }}>
            <span className="eyebrow">Reader profile</span>
            <h1 className="display" style={{ fontSize: 39, margin: "8px 0 10px" }}>
              {profile.name}
            </h1>
            <p className="muted" style={{ margin: 0 }}>
              @{profile.username} · Member since {formatDate(profile.memberSince)}
            </p>
            {(profile.study.university || profile.study.department || profile.study.yearOfStudy) && (
              <p className="muted" style={{ margin: "6px 0 0" }}>
                {[
                  profile.study.university,
                  profile.study.department,
                  profile.study.yearOfStudy ? `Year ${profile.study.yearOfStudy}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
            <p className="mono muted" style={{ fontSize: 10, margin: "10px 0 0", letterSpacing: ".06em" }}>
              {followers} {followers === 1 ? "follower" : "followers"} · {profile.counts.following} following
            </p>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18 }}>
          {profile.isSelf ? (
            <Link href="/me" className="btn">
              <UserCheck size={14} /> Edit your profile
            </Link>
          ) : (
            <button type="button" className={`btn ${following ? "" : "primary"}`} onClick={toggleFollow} disabled={busy}>
              {following ? <UserCheck size={14} /> : <UserPlus size={14} />}
              {following ? "Following" : "Follow"}
            </button>
          )}
          <Link href="/circles" className="btn ghost">
            Community
          </Link>
        </div>
      </header>

      {empty ? (
        <div className="empty-state" style={{ padding: "42px 24px" }}>
          <div className="empty-icon">🌱</div>
          <h3 style={{ margin: "0 0 6px" }}>Nothing shared yet</h3>
          <p>
            {profile.isSelf
              ? "Download, save or review a course and it will appear here."
              : `${profile.name} has not shared any activity yet.`}
          </p>
          <Link href="/browse" className="btn" style={{ marginTop: 18 }}>
            Browse courses
          </Link>
        </div>
      ) : (
        <div className="profile-sections">
          {s.downloads?.length ? (
            <Section icon={<Download size={14} />} title="Downloaded" count={s.downloads.length}>
              {s.downloads.map((row) => (
                <CourseLink key={row.id} course={row.course} when={row.createdAt} />
              ))}
            </Section>
          ) : null}

          {s.reviews?.length ? (
            <Section icon={<Star size={14} />} title="Reviews" count={s.reviews.length}>
              {s.reviews.map((row) => (
                <article key={row.id} className="dark-panel dark-panel--pad" style={{ marginBottom: 10 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="badge primary" aria-label={`${row.rating} out of 5`}>
                      <Star size={11} /> {row.rating || "—"}
                    </span>
                    <Link href={`/courses/${row.course.slug}`} style={{ fontWeight: 600 }}>
                      {row.course.title}
                    </Link>
                    <span className="muted mono" style={{ fontSize: 9 }}>
                      {formatDate(row.createdAt)}
                    </span>
                  </div>
                  {row.body && (
                    <p className="muted" style={{ fontSize: 12, lineHeight: 1.6, margin: "8px 0 0" }}>
                      “{row.body}”
                    </p>
                  )}
                </article>
              ))}
            </Section>
          ) : null}

          {s.saved?.length ? (
            <Section icon={<Bookmark size={14} />} title="Saved" count={s.saved.length}>
              {s.saved.map((row) => (
                <CourseLink key={row.course.id} course={row.course} when={row.createdAt} />
              ))}
            </Section>
          ) : null}

          {s.likes?.length ? (
            <Section icon={<Heart size={14} />} title="Liked" count={s.likes.length}>
              {s.likes.map((row) => (
                <CourseLink key={row.course.id} course={row.course} when={row.createdAt} />
              ))}
            </Section>
          ) : null}
        </div>
      )}

      {hidden.length > 0 && (
        <p className="muted" style={{ fontSize: 11, marginTop: 26, lineHeight: 1.6 }}>
          {profile.isSelf
            ? "Some sections are hidden by your privacy settings. Change them in Me → Privacy."
            : `${profile.name} keeps ${hidden.length === 4 ? "their activity" : "some activity"} private.`}
        </p>
      )}
    </main>
  );
}

function Section({
  icon,
  title,
  count,
  children,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section style={{ marginTop: 30 }}>
      <h2 style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, margin: "0 0 12px" }}>
        <span className="icon-badge icon-badge--gray" style={{ width: 28, height: 28 }}>
          {icon}
        </span>
        {title}
        <span className="muted mono" style={{ fontSize: 10 }}>
          {count}
        </span>
      </h2>
      {children}
    </section>
  );
}

function CourseLink({ course, when }: { course: ProfileCourse; when: string }) {
  return (
    <Link
      href={`/courses/${course.slug}`}
      className="dark-panel"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        padding: 10,
        marginBottom: 8,
        textDecoration: "none",
      }}
    >
      <span style={{ width: 64, flex: "none", aspectRatio: "16 / 10", borderRadius: 8, overflow: "hidden", position: "relative", background: "rgba(255,255,255,.05)" }}>
        <CoverImage src={course.thumbnailUrl} alt="" transform={{ width: 160 }} />
      </span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span style={{ display: "block", fontWeight: 600, fontSize: 13, lineHeight: 1.35 }}>{course.title}</span>
        <span className="muted mono" style={{ fontSize: 9 }}>
          {formatDate(when)}
        </span>
      </span>
    </Link>
  );
}
