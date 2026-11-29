import AsyncStorage from "@react-native-async-storage/async-storage";
import type {
  ActivityFeed,
  AppVersion,
  AssistantAnswer,
  AssistantStatus,
  Category,
  CategoryNode,
  CheckoutResult,
  MyCertificate,
  PremiumPerks,
  ReceiptRow,
  ReleaseNote,
  SupportSettings,
  SupportTicket,
  UpdatesFeed,
  VerifiedCertificate,
  CircleDetail,
  CircleLite,
  CollectionMembership,
  CourseCollection,
  CourseCollectionDetail,
  CourseDetail,
  CourseProgress,
  CourseSummary,
  DiscussionThread,
  HomeFeed,
  LearningPath,
  LearningPathDetail,
  Lecturer,
  LecturerDetail,
  LegalDoc,
  LegalStatus,
  Organization,
  OrganizationDetail,
  LessonDetail,
  LibraryData,
  NotificationItem,
  Plan,
  Review,
  ResourceDetail,
  ResourceList,
  UserProfile,
  UserStats,
} from "./types";

export const API_URL =
  process.env.EXPO_PUBLIC_API_URL ?? "https://syncourse-api.vercel.app";

/** The public site. Used for share links — a resource page reads fine without the app. */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL ?? "https://syncourse.pages.dev";

const TOKEN_KEY = "syncourse_token";

export class ApiError extends Error {
  status: number;
  /**
   * The native failure text, kept off `message` on purpose.
   *
   * The transport error used to be concatenated into the message as
   * `… Check your connection. [java.net.UnknownHostException: …]`, and the home
   * screen printed both that and `error.cause` straight onto the page — a reader
   * got a stack trace where a sentence belonged. Screens show `message`; this is
   * for the log.
   */
  detail?: string;
  constructor(status: number, message: string, detail?: string) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export async function getToken(): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function setToken(token: string | null): Promise<void> {
  try {
    if (token) await AsyncStorage.setItem(TOKEN_KEY, token);
    else await AsyncStorage.removeItem(TOKEN_KEY);
  } catch {
    // storage unavailable — continue without persistence
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  const token = await getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res: Response;
  try {
    // Android's default OkHttp timeout is ~10s, but the Render free tier
    // can cold-start for 30-60s — give it a real chance instead of failing.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      res = await fetch(`${API_URL}/api${path}`, { ...options, headers, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    const aborted = e instanceof Error && e.name === "AbortError";
    const native =
      ((e as { cause?: { message?: string } })?.cause?.message as string) ||
      ((e as { cause?: unknown })?.cause as string) ||
      "";
    // Deep diagnostic: log the full error so we can read it from logcat.
    try {
      const err = e as Error & { cause?: unknown };
      console.log(
        "[net-diag] fetch failed",
        path,
        "url=", `${API_URL}/api${path}`,
        "message=", err?.message,
        "name=", err?.name,
        "cause=",
        typeof err?.cause === "string"
          ? err.cause
          : JSON.stringify(err?.cause ?? null),
        "stack=", err?.stack?.slice(0, 500),
      );
    } catch {
      /* logging must never break the app */
    }
    throw new ApiError(
      0,
      aborted
        ? "The server is waking up — please retry."
        : "Cannot reach the server. Check your connection.",
      native || undefined,
    );
  }
  const text = await res.text();
  // Hosting/proxy failures return HTML. Parsing it as JSON replaced the HTTP
  // status with "Unexpected token '<'" and hid what actually happened.
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      if (res.ok) throw new ApiError(res.status, "The server returned an unreadable response");
    }
  }
  if (!res.ok) {
    const message =
      typeof data?.message === "string"
        ? data.message
        : Array.isArray(data?.message)
          ? data.message.join(", ")
          : `Request failed (${res.status})`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export const get = <T>(path: string) => request<T>(path);
export const post = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "POST",
    body: body ? JSON.stringify(body) : undefined,
  });
export const patch = <T>(path: string, body?: unknown) =>
  request<T>(path, {
    method: "PATCH",
    body: body ? JSON.stringify(body) : undefined,
  });
export const del = <T>(path: string) => request<T>(path, { method: "DELETE" });

// --- auth ---
export async function login(email: string, password: string) {
  const data = await post<{ accessToken: string }>("/auth/login", {
    email,
    password,
  });
  await setToken(data.accessToken);
}

export async function register(name: string, username: string, email: string, password: string) {
  // username is required by the API's RegisterDto — omitting it made every
  // mobile signup fail with a 400 from the global ValidationPipe
  const data = await post<{ requiresVerification?: boolean; accessToken?: string }>("/auth/register", {
    name,
    username,
    email,
    password,
  });
  if (data.requiresVerification) return true;
  if (data.accessToken) await setToken(data.accessToken);
  return false;
}

export const verifyEmail = (email: string, code: string) =>
  post<{ accessToken: string }>("/auth/verify", { email, code });

export const resendVerification = (email: string) =>
  post<{ sent: boolean }>("/auth/resend-verification", { email });

export const googleExchange = (code: string, redirectUri: string) =>
  post<{ accessToken: string }>("/auth/google/exchange", { code, redirectUri });

/** Which external doors this deployment can open. The UI hides the rest. */
export const authProviders = () => get<{ google: boolean; github: boolean }>("/auth/providers");

/** Detach an external identity. The account keeps its password or other door. */
export const unlinkGithub = () => post("/users/me/unlink-github");
export const unlinkGoogle = () => post("/users/me/unlink-google");

export const logout = () => setToken(null);

// --- catalog ---
export const home = () => get<HomeFeed>("/home");

export const browse = (params: {
  sort?: string;
  category?: string;
  level?: string;
  minRating?: number;
  q?: string;
  lecturer?: string;
  organization?: string;
  /** `course` or `mini-course`. */
  contentType?: string;
  /** `premium` or `free`; absent means both. */
  premium?: string;
  limit?: number;
  /** Rows to skip. The Browse tab pages with this; the rails ask for one page. */
  offset?: number;
}) => {
  const qs = new URLSearchParams();
  if (params.sort) qs.set("sort", params.sort);
  if (params.category) qs.set("category", params.category);
  if (params.level) qs.set("level", params.level);
  if (params.minRating) qs.set("minRating", String(params.minRating));
  if (params.q) qs.set("q", params.q);
  if (params.lecturer) qs.set("lecturer", params.lecturer);
  if (params.organization) qs.set("organization", params.organization);
  if (params.contentType) qs.set("contentType", params.contentType);
  if (params.premium) qs.set("premium", params.premium);
  qs.set("limit", String(params.limit ?? 60));
  if (params.offset) qs.set("offset", String(params.offset));
  return get<{ total: number; counts?: Record<string, number>; results: CourseSummary[] }>(
    `/courses?${qs.toString()}`
  );
};

export const courseDetail = (slug: string) => get<CourseDetail>(`/courses/${slug}`);
export const lessonDetail = (lessonId: string) => get<LessonDetail>(`/lessons/${lessonId}`);

// --- progress & certificates ---
// Completion is free; the certificate is the Premium part. The course page and
// a lesson page read and write the same per-course progress row.
export const courseProgress = (slug: string) => get<CourseProgress>(`/courses/${slug}/progress`);
export const markCourseUnit = (slug: string, unitId: string, completed: boolean) =>
  post<CourseProgress>(`/courses/${slug}/progress`, { unitId, completed });
export const markLessonProgress = (lessonId: string, completed: boolean) =>
  post<CourseProgress>(`/lessons/${lessonId}/progress`, { completed });
export const issueCertificate = (slug: string) =>
  post<{ serial: string; issuedAt: string; verifyUrl: string; pdfUrl: string }>(
    `/courses/${slug}/certificate`,
    {},
  );
export const videoUrl = (lessonId: string) =>
  get<{ url: string; expiresAt: string }>(`/lessons/${lessonId}/video-url`);
export const fileUrl = (lessonId: string, attachmentId: string) =>
  get<{ url: string; expiresAt: string; fileName: string; fileType: string; sizeMb: number }>(
    `/lessons/${lessonId}/file-url?attachmentId=${attachmentId}`
  );

// --- library ---
// No enrol: a course is delivered whole through the Telegram bot. Progress
// lives on the course page (`courseProgress` above); the library signals are
// saved, liked and downloaded.
// Both toggles answer with the state they left behind, so a screen can show the
// truth after one tap without waiting for /me/learning to come back.
export const toggleSave = (slug: string) => post<{ saved: boolean }>(`/courses/${slug}/save`);
export const toggleLike = (slug: string) => post<{ liked: boolean; likeCount: number }>(`/courses/${slug}/like`);
export const myLibrary = () => get<LibraryData>("/me/learning");

// --- search ---
export const search = (q: string, opts: { limit?: number; offset?: number } = {}) => {
  const parts = [`q=${encodeURIComponent(q)}`];
  if (opts.limit !== undefined) parts.push(`limit=${opts.limit}`);
  if (opts.offset !== undefined) parts.push(`offset=${opts.offset}`);
  return get<{
    query: string;
    total: number;
    limit: number;
    offset: number;
    courses: CourseSummary[];
    lecturers: unknown[];
    organizations: unknown[];
    trending: string[];
  }>(`/search?${parts.join("&")}`);
};
export const trendingSearches = () =>
  get<{ trending: string[] }>("/search/trending");

// --- collections ---
export const myLists = () => get<CourseCollection[]>("/me/lists");
export const createList = (input: { name: string; description?: string; visibility?: string }) =>
  post<CourseCollection>("/lists", {
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    visibility: input.visibility ?? "private",
  });
export const listDetail = (id: string) => get<CourseCollectionDetail>(`/lists/${id}`);
export const updateList = (
  id: string,
  data: { name?: string; description?: string; visibility?: "public" | "private" },
) => patch<CourseCollectionDetail>(`/lists/${id}`, data);
export const deleteList = (id: string) => del<{ deleted: boolean }>(`/lists/${id}`);
/** Every mutation answers with the whole list, so the screen never patches counts by hand. */
export const addListItems = (id: string, courseIds: string[]) =>
  post<CourseCollectionDetail>(`/lists/${id}/items`, { courseIds });
export const removeListItem = (id: string, courseId: string) =>
  del<CourseCollectionDetail>(`/lists/${id}/items/${courseId}`);
export const toggleListSave = (id: string) => post<{ saved: boolean }>(`/lists/${id}/save`);
/** My lists plus whether each already holds this course — one request, both halves. */
export const listsForCourse = (courseId: string) =>
  get<CollectionMembership[]>(`/me/lists/for-course?courseId=${encodeURIComponent(courseId)}`);

// --- payments ---
export const plans = () => get<Plan[]>("/payments/plans");
export const checkout = (planId: string, method: string) =>
  post<CheckoutResult>("/payments/checkout", {
    planId,
    method,
    currency: method === "telebirr" ? "ETB" : "USD",
  });
export const submitReference = (subscriptionId: string, reference: string) =>
  post<{ submitted: boolean; message: string }>(`/payments/subscriptions/${subscriptionId}/reference`, {
    reference,
  });

// --- circles ---
export const circles = () => get<CircleLite[]>("/circles");
export const createCircle = (input: { name: string; description?: string }) =>
  post<CircleDetail>("/circles", input);
export const circleDetail = (id: string) => get<CircleDetail>(`/circles/${id}`);
export const joinCircle = (id: string) => post<{ joined: boolean }>(`/circles/${id}/join`);
/** Refuses for the owner — leaving would strand a circle nobody could edit again. */
export const leaveCircle = (id: string) => post<{ left: boolean }>(`/circles/${id}/leave`);
export const updateCircle = (id: string, data: { name?: string; description?: string }) =>
  patch<CircleDetail>(`/circles/${id}`, data);
export const deleteCircle = (id: string) => del<{ deleted: boolean }>(`/circles/${id}`);
/** Wall posts. Each mutation returns the refreshed circle, counts included. */
export const createCirclePost = (id: string, body: string, courseId?: string) =>
  post<CircleDetail>(`/circles/${id}/posts`, { body, ...(courseId ? { courseId } : {}) });
export const deleteCirclePost = (id: string, postId: string) =>
  del<CircleDetail>(`/circles/${id}/posts/${postId}`);
export const removeCircleMember = (id: string, memberId: string) =>
  del<CircleDetail>(`/circles/${id}/members/${memberId}`);
export const activityFeed = () => get<ActivityFeed>("/activity");

// --- users ---
export const me = () => get<UserProfile>("/users/me");
export const stats = () => get<UserStats>("/users/me/stats");
export const updateProfile = (data: {
  name?: string;
  username?: string;
  gender?: string | null;
  avatarUrl?: string;
  yearOfStudy?: number | null;
  department?: string | null;
  university?: string | null;
  interests?: string[];
  settings?: Record<string, unknown>;
  privacy?: Record<string, string>;
}) =>
  request<UserProfile>("/users/me", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
export const completeOnboarding = (interests: string[]) =>
  post<{ onboardedAt: string | null; interests: string[] }>("/users/me/onboarding", { interests });
export const linkTelegram = (telegramUsername: string) =>
  post("/auth/link-telegram", { telegramUsername });
export const terminateSession = (sessionId: string) =>
  post(`/users/sessions/${sessionId}/terminate`);
export const changePassword = (currentPassword: string, newPassword: string) =>
  post("/users/me/change-password", { currentPassword, newPassword });
export const forgotPassword = (email: string) =>
  post("/auth/forgot-password", { email });
/** Step 2 of the reset: trade the emailed 6-digit code for a short-lived token. */
export const verifyResetCode = (email: string, code: string) =>
  post<{ verified: boolean; resetToken: string }>("/auth/verify-reset", { email, code });
/** Step 3: set the new password using the token from step 2. */
export const resetPassword = (token: string, password: string) =>
  post<{ reset: boolean }>("/auth/reset-password", { token, password });

export const recordDownload = (lessonId: string, quality?: string) =>
  post<{ id: string; recorded: boolean }>(`/lessons/${lessonId}/download`, quality ? { quality } : undefined);
export const downloadToTelegram = (lessonId: string) =>
  post<{ status: string; message: string }>(`/lessons/${lessonId}/download-to-telegram`);

// --- catalog extras ---
export const categories = () => get<Category[]>("/categories");
export const lecturers = () => get<Lecturer[]>("/lecturers");
export const organizations = () => get<Organization[]>("/organizations");
export const lecturerDetail = (slug: string) => get<LecturerDetail>(`/lecturers/${slug}`);
export const organizationDetail = (slug: string) => get<OrganizationDetail>(`/organizations/${slug}`);
export const learningPaths = () => get<LearningPath[]>("/learning-paths");
export const learningPath = (id: string) => get<LearningPathDetail>(`/learning-paths/${id}`);

// --- resources (cheat-sheets, roadmaps, notes) ---
// Not Telegram-gated like a course: the body travels with the row and the media
// are served straight from Cloudinary, so the app can show the whole artefact.
export const resources = (params: {
  type?: string;
  category?: string;
  tag?: string;
  q?: string;
  sort?: string;
  limit?: number;
  offset?: number;
} = {}) => {
  const qs = new URLSearchParams();
  if (params.type) qs.set("type", params.type);
  if (params.category) qs.set("category", params.category);
  if (params.tag) qs.set("tag", params.tag);
  if (params.q) qs.set("q", params.q);
  if (params.sort) qs.set("sort", params.sort);
  qs.set("limit", String(params.limit ?? 24));
  if (params.offset) qs.set("offset", String(params.offset));
  return get<ResourceList>(`/resources?${qs.toString()}`);
};
export const resourceDetail = (slug: string) => get<ResourceDetail>(`/resources/${slug}`);
/** Counted apart from views, so "downloaded 400 times" means the files, not the page. */
export const countResourceDownload = (slug: string) =>
  post<{ ok: boolean; downloadCount: number }>(`/resources/${slug}/download`);

// --- ratings & reviews ---
export const rateCourse = (slug: string, stars: number) =>
  post<{ ratingAvg: number }>(`/courses/${slug}/rate`, { stars });
export const postReview = (slug: string, body: string, containsSpoilers: boolean) =>
  post<Review>(`/courses/${slug}/reviews`, { body, containsSpoilers });
// Authors own their words: edit fixes them, delete withdraws them. Replies are
// Review rows too, so both paths address them the same way.
export const editReview = (id: string, body: string) =>
  patch<{ id: string; body: string; editedAt: string | null }>(`/reviews/${id}`, { body });
export const deleteReview = (id: string) =>
  del<{ deleted: boolean; id: string; repliesRemoved: number }>(`/reviews/${id}`);

// --- images (Cloudinary) + course covers ---
export const uploadImage = (input: { dataUrl?: string; imageUrl?: string }) =>
  post<{ url: string; publicId: string }>("/images/upload", input);

export const setCourseCover = (slug: string, thumbnailUrl: string, bannerUrl?: string) =>
  post<{ slug: string; thumbnailUrl: string | null; bannerUrl: string | null }>(`/admin/courses/${slug}/cover`, {
    thumbnailUrl,
    ...(bannerUrl ? { bannerUrl } : {}),
  });

// --- discussion threads ---
export const discussion = (slug: string) =>
  get<{ courseId: string; total: number; threads: DiscussionThread[] }>(
    `/courses/${slug}/discussion`
  );
export const postDiscussion = (slug: string, body: string, parentId?: string) =>
  post<DiscussionThread>(`/courses/${slug}/discussion`, {
    body,
    ...(parentId ? { parentId } : {}),
  });
export const toggleUpvote = (reviewId: string) =>
  post<{ upvoted: boolean; upvotes: number }>(`/discussion/${reviewId}/upvote`);

// --- notifications & changelog ---
export const notifications = () =>
  get<{ unread: number; notifications: NotificationItem[] }>("/notifications");
export const markNotificationsRead = () => post("/notifications/read");
export const markNotificationRead = (id: string) => post(`/notifications/read/${id}`);
export const sendReminder = (title: string, body: string) =>
  post("/notifications/send", {
    type: "telegram_reminder",
    title,
    body,
  });
export const appVersions = () => get<AppVersion[]>("/app-versions");

// --- legal documents & consent ---
export const legalDocuments = (type?: string) =>
  get<LegalDoc[]>(type ? `/legal?type=${encodeURIComponent(type)}` : "/legal");
/** What this user has yet to agree to, and what they already have. */
export const pendingLegal = () => get<LegalStatus>("/legal/pending");
export const acceptLegal = (types: string[]) =>
  post<LegalStatus>("/legal/accept", { types, source: "mobile" });

// --- shelves (books / Ethiopian study material) ----------------------------
/**
 * The whole category tree in one request. Books and Ethiopian material are
 * shelves inside it, so the app does not need a second taxonomy of its own —
 * `books` and `ethiopian` are the roots, and every child links into the same
 * resource library with a category filter.
 */
export const categoryTree = () => get<CategoryNode[]>("/categories/tree");

// --- release notes ---------------------------------------------------------
/** The public "What's new" feed, written from the admin console. */
export const updates = (limit = 20) => get<UpdatesFeed>(`/updates?limit=${limit}`);

// --- certificates ----------------------------------------------------------
export const myCertificates = () => get<MyCertificate[]>("/certificates/me");
export const certificate = (serial: string) =>
  get<VerifiedCertificate>(`/certificates/${encodeURIComponent(serial)}`);
export const certificatePdfUrl = (serial: string) =>
  `${API_URL}/api/certificates/${encodeURIComponent(serial)}/pdf`;

// --- recommendations -------------------------------------------------------
export const forYou = (limit = 24) =>
  get<{ source: string; courses: CourseSummary[] }>(`/recommendations/for-you?limit=${limit}`);
export const forYear = (limit = 10) =>
  get<{ source: string; courses: CourseSummary[] }>(`/recommendations/for-year?limit=${limit}`);

// --- support ---------------------------------------------------------------
export const supportSettings = () => get<SupportSettings>("/support/settings");
export const mySupportTickets = () => get<SupportTicket[]>("/support/tickets");
export const supportTicket = (id: string) => get<SupportTicket>(`/support/tickets/${id}`);
export const createSupportTicket = (input: {
  message: string;
  subject?: string;
  name?: string;
  email?: string;
}) => post<{ id: string; status: string }>("/support/tickets", input);
export const replySupportTicket = (id: string, message: string) =>
  post<SupportTicket>(`/support/tickets/${id}/messages`, { message });

// --- assistant -------------------------------------------------------------
export const assistantStatus = () => get<AssistantStatus>("/assistant/status");
export const askAssistant = (input: {
  question: string;
  courseSlug?: string;
  history?: { role: "user" | "assistant"; content: string }[];
}) => post<AssistantAnswer>("/assistant/ask", input);

// --- premium account extras ------------------------------------------------
export const receipts = () => get<ReceiptRow[]>("/payments/receipts");
export const receiptPdfUrl = (id: string) => `${API_URL}/api/payments/receipts/${id}/pdf`;
export const perks = () => get<PremiumPerks>("/payments/perks");
export const redeemCode = (code: string) =>
  post<{ redeemed: boolean; already: boolean; planExpiresAt: string }>("/payments/redeem", { code });

// --- publishers ------------------------------------------------------------
/** A publisher page is the organization record under another name. */
export const publisherDetail = (slug: string) => organizationDetail(slug);
