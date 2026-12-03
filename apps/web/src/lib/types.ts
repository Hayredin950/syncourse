export interface CourseSummary {
  id: string;
  title: string;
  slug: string;
  description: string;
  thumbnailUrl: string | null;
  level: string;
  durationMin: number;
  lessonCount: number;
  ratingAvg: number;
  ratingCount: number;
  downloadCount: number;
  isPremium: boolean;
  isFeatured: boolean;
  contentType: string;
  categoryNames: string[];
  /** First credit only — kept for compact rows. Use `lecturerNames` for the full list. */
  lecturerName: string | null;
  /** Every teacher credited, in the order the course credits them. */
  lecturerNames: string[];
  organizationName: string | null;
  publishedAt: string;
  /** Trailer URL, when the course has one. Used by the opt-in preview setting. */
  previewVideoUrl?: string | null;
  rank?: number;
  isNew?: boolean;
  /** Set only while a new drop is still Premium-first. */
  earlyAccessUntil?: string | null;
  /** True when the signed-in reader already saved this course. */
  saved?: boolean;
}

export interface LessonLite {
  id: string;
  title: string;
  orderIndex: number;
  type: string;
  durationSec: number;
  isPreview: boolean;
}

export interface Section {
  id: string;
  title: string;
  orderIndex: number;
  lessons: LessonLite[];
}

export interface RatingBlock {
  avg: number;
  count: number;
  distribution: Record<string, number>;
}

export interface ReviewRow {
  id: string;
  userName: string;
  /** Handle for `/u/<username>`; absent on older payloads and anonymous rows. */
  username?: string | null;
  userAvatar: string | null;
  isStaff: boolean;
  rating: number;
  body: string;
  containsSpoilers: boolean;
  editedAt: string | null;
  createdAt: string;
  replyCount: number;
  upvotes?: number;
  upvoted?: boolean;
  /** True when the signed-in reader wrote it — gates the edit and delete controls. */
  mine?: boolean;
  replies?: ReviewRow[];
}

/** A read-only table of contents produced by the guard without extracting. */
export interface ArchiveManifestEntry {
  name: string;
  size: number;
  kind: string;
}
export interface ArchiveManifest {
  entryCount: number;
  totalBytes: number;
  truncated: boolean;
  entries: ArchiveManifestEntry[];
  kinds: { label: string; count: number; bytes: number }[];
}

export interface TelegramFile {
  /** Null for a locked reader: the server withholds the delivery id. */
  id: string | null;
  moduleTitle: string | null;
  moduleOrder: number;
  partIndex: number;
  fileName: string | null;
  fileSizeMb: number | null;
  chatUsername: string | null;
  caption: string | null;
  manifest: ArchiveManifest | null;
}

/** The live lock state for one course, decided by the server. */
export interface CourseAccessState {
  canDownload: boolean;
  reason: "free" | "owned" | "subscription" | "legacy" | "locked" | "quota";
  owned: boolean;
  premiumActive: boolean;
  expiresAt: string | null;
  quota: { used: number; limit: number; remaining: number } | null;
  extraDownloadOffered: boolean;
  extraDownloadEtb: number;
  memberPriceEtb: number | null;
  memberDiscountPct: number;
  extraDownloads: { used: number; limit: number } | null;
  memberPurchases: { used: number; limit: number } | null;
}

export interface CourseDetail extends CourseSummary {
  bannerUrl: string | null;
  previewVideoUrl: string | null;
  language: string;
  originalPrice: number | null;
  price: number | null;
  prerequisites: string | null;
  tags: string[];
  audience: string[];
  /** First credit, kept in step with `lecturers[0]` for older callers. */
  lecturer: { id: string; name: string; slug: string; photoUrl: string | null; bio: string | null; credentials: string | null } | null;
  lecturers: { id: string; name: string; slug: string; photoUrl: string | null; bio: string | null; credentials: string | null }[];
  organization: { id: string; name: string; slug: string; logoUrl: string | null; description: string | null; subscribers: number } | null;
  sections: Section[];
  ratings: RatingBlock;
  /** Whether this reader saved / liked / rated it, plus the public like tally. */
  saved: boolean;
  liked: boolean;
  likeCount: number;
  myRating: number;
  /** Real length of the top-level thread — `reviews` is only the preview. */
  reviewTotal: number;
  reviews: ReviewRow[];
  downloads: { total: number; last30: number; last7: number; today: number; sparkline?: number[] };
  /** Server-decided lock state; older API responses omit it. */
  access?: CourseAccessState;
  telegramFiles: TelegramFile[];
}

/** One branch of the category tree, with course and resource counts. */
export interface CategoryNode {
  id: string;
  name: string;
  slug: string;
  icon: string;
  coverImage: string | null;
  parentId: string | null;
  courseCount: number;
  resourceCount: number;
  children: CategoryNode[];
}

export interface LecturerRow {
  id: string;
  name: string;
  slug: string;
  photoUrl: string | null;
  bio: string | null;
  credentials: string | null;
  courseCount: number;
}

export interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  subscribers: number;
  courseCount: number;
}

export interface LearningPathRow {
  id: string;
  title: string;
  description: string;
  coverUrl: string | null;
  courseCount: number;
  ratingAvg: number;
  totalVotes: number;
  courses: { id: string; title: string; slug: string; thumbnailUrl: string | null }[];
}

export interface LecturerDetail {
  id: string;
  name: string;
  slug: string;
  photoUrl: string | null;
  bio: string | null;
  credentials: string | null;
  socialLinks: Record<string, string>;
  createdAt: string;
  courses: {
    id: string;
    title: string;
    slug: string;
    description: string;
    thumbnailUrl: string | null;
    level: string;
    durationMin: number;
    ratingAvg: number;
    ratingCount: number;
    downloadCount: number;
    publishedAt: string;
    contentType?: string;
  }[];
}

export interface OrganizationDetail {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  orgType?: string; // university | company | publisher
  subscribers: number;
  createdAt: string;
  courses: {
    id: string;
    title: string;
    slug: string;
    description: string;
    thumbnailUrl: string | null;
    level: string;
    durationMin: number;
    ratingAvg: number;
    ratingCount: number;
    downloadCount: number;
    publishedAt: string;
  }[];
}

export interface HomeData {
  trending: CourseSummary[];
  latest: CourseSummary[];
  topRated: CourseSummary[];
  bestOf: { id: string; name: string; slug: string; logoUrl: string | null; courseCount: number; courses: CourseSummary[] }[];
  featuredPaths: {
    id: string;
    title: string;
    description: string;
    coverUrl: string | null;
    courseCount: number;
    ratingAvg: number;
    totalVotes: number;
    courses: { id: string; title: string; slug: string; thumbnailUrl: string | null }[];
  }[];
  categories: { id: string; name: string; slug: string; icon: string; coverImage: string | null; courseCount: number }[];
  lecturers: { id: string; name: string; slug: string; photoUrl: string | null; credentials: string | null; courseCount: number }[];
  organizations: { id: string; name: string; slug: string; logoUrl: string | null; subscribers: number; courseCount: number }[];
}

export interface DiscussionThread {
  id: string;
  userName: string;
  userAvatar: string | null;
  isStaff: boolean;
  body: string;
  containsSpoilers: boolean;
  upvotes: number;
  upvoted: boolean;
  replyCount: number;
  createdAt: string;
  depth: number;
  replies?: DiscussionThread[];
}

export interface LessonDetail {
  id: string;
  title: string;
  orderIndex: number;
  type: string;
  durationSec: number;
  isPreview: boolean;
  sectionTitle: string | null;
  course: { id: string; title: string; slug: string };
  /** Course-order neighbours, so autoplay and keyboard nav need no extra call. */
  nextLesson: { id: string; title: string } | null;
  previousLesson: { id: string; title: string } | null;
  notes: {
    id: string;
    title: string;
    richText: string;
    imageUrls: string[];
    pdfUrl: string | null;
    isCheatsheet: boolean;
  }[];
  files: {
    id: string;
    label: string;
    format: string;
    sizeMb: number;
    durationSec: number;
    codec: string | null;
    hasSubtitles: boolean;
    audio: string | null;
    isBest: boolean;
  }[];
  attachments: {
    id: string;
    fileType: string;
    sizeMb: number;
    fileName: string;
  }[];
  /** True when Premium is required to see notes/attachments on this lesson. */
  locked?: boolean;
}

/** GET /me/learning — what a reader saved, liked and downloaded. */
export interface LibraryCourse {
  id: string;
  title: string;
  slug: string;
  description: string;
  thumbnailUrl: string | null;
  level: string;
  ratingAvg: number;
  ratingCount: number;
  downloadCount: number;
  isPremium: boolean;
  savedAt?: string;
  likedAt?: string;
  downloadedAt?: string;
}

export interface LibraryData {
  saved: LibraryCourse[];
  liked: LibraryCourse[];
  downloaded: LibraryCourse[];
  counts: { saved: number; liked: number; downloaded: number };
}

export interface CircleLite {
  id: string;
  name: string;
  description: string | null;
  owner: { name: string; avatarUrl: string | null; username: string };
  memberCount: number;
  postCount: number;
  joined: boolean;
  isOwner: boolean;
  createdAt: string;
}

export interface CircleMemberRow {
  id: string;
  name: string;
  avatarUrl: string | null;
  username: string;
  role: string;
  joinedAt: string;
}

/**
 * A post on the circle wall. `canDelete` is decided by the API (author or owner)
 * so neither client has to re-implement the rule and get it subtly wrong.
 */
export interface CirclePost {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; name: string; avatarUrl: string | null; username: string };
  course: { id: string; title: string; slug: string; thumbnailUrl: string | null } | null;
  canDelete: boolean;
}

export interface CircleDetail extends CircleLite {
  canPost: boolean;
  members: CircleMemberRow[];
  posts: CirclePost[];
  activity: {
    type: "review" | "download" | "save" | "like";
    id: string;
    userName: string;
    userAvatar: string | null;
    username: string;
    course: { id: string; title: string; slug: string; thumbnailUrl: string | null };
    body?: string;
    createdAt: string;
  }[];
}

/** A list as it appears in a grid or a rail — covers, counts, no items. */
export interface CollectionSummary {
  id: string;
  name: string;
  description: string | null;
  visibility: "public" | "private";
  savesCount: number;
  itemCount: number;
  ownerName: string | null;
  ownerUsername: string | null;
  ownerAvatarUrl?: string | null;
  createdAt: string;
  updatedAt: string;
  covers: string[];
}

export interface CollectionItemRow {
  id: string;
  title: string;
  slug: string;
  thumbnailUrl: string | null;
  ratingAvg: number;
  ratingCount: number;
  level: string;
  addedAt: string;
  /**
   * The rest of what a course card prints. Optional because the API that serves
   * them deploys separately from this build — a card missing a duration reads
   * as a card, one missing `title` would not.
   */
  description?: string;
  durationMin?: number;
  lessonCount?: number;
  downloadCount?: number;
  isPremium?: boolean;
  contentType?: string;
  lecturerNames?: string[];
  saved?: boolean;
}

export interface CollectionDetail {
  id: string;
  name: string;
  description: string | null;
  visibility: "public" | "private";
  savesCount: number;
  itemCount: number;
  ownerName: string;
  ownerUsername: string;
  ownerAvatarUrl?: string | null;
  isOwner: boolean;
  saved: boolean;
  createdAt: string;
  updatedAt: string;
  items: CollectionItemRow[];
}

/** One row of the "Add to list" sheet: a list plus whether it already holds the course. */
export interface CollectionMembership {
  id: string;
  name: string;
  visibility: "public" | "private";
  itemCount: number;
  contains: boolean;
}

export interface ProfileCourse {
  id: string;
  title: string;
  slug: string;
  thumbnailUrl: string | null;
}

/** The public half of a reader profile — see `UsersService.publicProfile`. */
export interface PublicProfile {
  id: string;
  name: string;
  username: string;
  avatarUrl: string | null;
  memberSince: string;
  isSelf: boolean;
  following: boolean;
  study: {
    university: string | null;
    department: string | null;
    yearOfStudy: number | null;
  };
  counts: { followers: number; following: number };
  sections: {
    downloads?: { id: string; createdAt: string; course: ProfileCourse }[];
    reviews?: { id: string; body: string; createdAt: string; rating: number; course: ProfileCourse }[];
    saved?: { createdAt: string; course: ProfileCourse }[];
    likes?: { createdAt: string; course: ProfileCourse }[];
  };
}

export interface ActivityFeed {
  followingCount: number;
  items: {
    type: "review" | "download" | "save" | "like";
    id: string;
    userName: string;
    userAvatar: string | null;
    username: string;
    course: { id: string; title: string; slug: string; thumbnailUrl: string | null };
    body?: string;
    createdAt: string;
  }[];
}

export interface Plan {
  id: string;
  name: string;
  durationDays: number;
  priceEtb: number;
  priceUsd: number;
  weeklyEtb: number;
  isBestValue: boolean;
}

// --- admin CMS ---
export interface AdminCourseRow {
  id: string;
  title: string;
  slug: string;
  contentType: string;
  thumbnailUrl: string | null;
  isPremium: boolean;
  isFeatured: boolean;
  ratingAvg: number;
  downloadCount: number;
  deleted: boolean;
  sectionCount: number;
  fileCount: number;
  createdAt: string;
  publishedAt: string;
  updatedAt: string;
  level: string | null;
  /** Every teacher, already joined for the table cell: "Andrei Neagoie, Daniel Bourke". */
  lecturer: string | null;
  organization: string | null;
}

export type AdminBatchField =
  | "lecturer"
  | "organization"
  | "category"
  | "level"
  | "prerequisites"
  | "audience"
  | "tags"
  | "isPremium";

export type AdminBatchMode = "add" | "remove" | "replace";

export interface AdminBatchCourse {
  id: string;
  slug: string;
  title: string;
  contentType: string;
  isPremium: boolean;
  level: string | null;
  organization: string | null;
  lecturers: string[];
  categories: string[];
  tags: string[];
  audience: string[];
  prerequisites: string | null;
}

export interface AdminBatchOptions {
  courses: AdminBatchCourse[];
  lecturers: { id: string; name: string }[];
  organizations: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  levels: { id: string; name: string }[];
  tags: string[];
  audience: string[];
}

export interface AdminBatchEntry {
  courseId: string;
  lecturerIds?: string[];
  legacyLecturerId?: string | null;
  organizationId?: string | null;
  categoryIds?: string[];
  levelId?: string | null;
  prerequisites?: string | null;
  audience?: string[];
  tags?: string[];
  isPremium?: boolean;
}

export interface AdminBatchSnapshot {
  field: AdminBatchField;
  mode: AdminBatchMode;
  value: string;
  entries: AdminBatchEntry[];
}

export interface AdminBatchResult {
  applied: number;
  field: AdminBatchField;
  mode: AdminBatchMode;
  value: string;
  snapshot: AdminBatchSnapshot;
}

export interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  username: string;
  avatarUrl: string | null;
  isStaff: boolean;
  isVerified: boolean;
  planType: string;
  planExpiresAt: string | null;
  premiumActive: boolean;
  premiumRevokedAt: string | null;
  bannedAt: string | null;
  suspendedAt: string | null;
  state: "active" | "banned" | "suspended" | string;
  createdAt: string;
  downloads: number;
  reviews: number;
  lists: number;
  subscriptions: number;
  courseOrders: number;
}

export interface AdminStats {
  courses: number;
  users: number;
  premiumSubscribers: number;
  revenue30d: number;
  revenue30dUsd?: number;
  pendingPayments: number;
  reviewsTotal: number;
  reviews7d: number;
  lists: number;
  circles: number;
}

export interface AdminActivityEvent {
  type: "user" | "review" | "payment" | "course";
  title: string;
  detail?: string;
  createdAt: string;
}

export interface AdminReviewRow {
  id: string;
  body: string;
  containsSpoilers: boolean;
  createdAt: string;
  author: { id: string; name: string; email: string; avatarUrl: string | null };
  course: { id: string; slug: string; title: string; thumbnailUrl: string | null };
  replyCount: number;
  upvoteCount: number;
}

export interface AdminPaymentRow {
  id: string;
  planName: string;
  paymentMethod: string;
  amount: number;
  currency: string;
  status: string;
  txReference: string | null;
  createdAt: string;
  rejectionReason: string | null;
  pendingReason: string | null;
  actualAmount: number | null;
  actualCurrency: string | null;
  paymentRail: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  gatewayMetadata: unknown;
  user: { id: string; name: string; email: string; telegramUsername: string | null };
  references: { id: string; reference: string; verified: boolean; submittedAt: string }[];
  tikur: {
    paymentNumber: string;
    status: string;
    amount: number;
    currency: string;
    reference: string | null;
    payerName: string | null;
    bankCode: string | null;
    verificationId: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
    raw: unknown;
  } | null;
}

export interface AdminCourseOrderRow {
  id: string;
  kind: string;
  amountEtb: number;
  currency: string;
  status: string;
  paymentMethod: string;
  accessDays: number;
  createdAt: string;
  approvedAt: string | null;
  rejectionReason: string | null;
  pendingReason: string | null;
  actualAmount: number | null;
  actualCurrency: string | null;
  paymentRail: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  gatewayMetadata: unknown;
  user: { id: string; name: string; email: string; telegramUsername: string | null };
  course: { id: string; title: string; slug: string; thumbnailUrl: string | null };
  tikur: {
    paymentNumber: string;
    status: string;
    amount: number;
    currency: string;
    reference: string | null;
    payerName: string | null;
    bankCode: string | null;
    verificationId: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
    raw: unknown;
  } | null;
}

export interface AdminUserSubscription {
  id: string;
  planName: string;
  planLabel: string;
  paymentMethod: string;
  amount: number;
  currency: string;
  status: string;
  txReference: string | null;
  createdAt: string;
  rejectionReason: string | null;
  pendingReason: string | null;
  actualAmount: number | null;
  actualCurrency: string | null;
  paymentRail: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  gatewayMetadata: unknown;
  periodStart: string | null;
  periodEnd: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedByName: string | null;
  revokeReason: string | null;
  references: { id: string; reference: string; verified: boolean; submittedAt: string }[];
  tikur: {
    paymentNumber: string;
    status: string;
    amount: number;
    currency: string;
    reference: string | null;
    payerName: string | null;
    bankCode: string | null;
    verificationId: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
    raw: unknown;
  } | null;
}

export interface AdminUserCourseOrder {
  id: string;
  kind: string;
  amountEtb: number;
  currency: string;
  status: string;
  paymentMethod: string;
  accessDays: number;
  createdAt: string;
  approvedAt: string | null;
  rejectionReason: string | null;
  pendingReason: string | null;
  actualAmount: number | null;
  actualCurrency: string | null;
  paymentRail: string | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  gatewayMetadata: unknown;
  course: { id: string; title: string; slug: string; thumbnailUrl: string | null };
  access: {
    id: string;
    status: string;
    source: string;
    startsAt: string;
    expiresAt: string | null;
    downloadAllowed: boolean;
  } | null;
  tikur: {
    paymentNumber: string;
    status: string;
    amount: number;
    currency: string;
    reference: string | null;
    payerName: string | null;
    bankCode: string | null;
    verificationId: string | null;
    verifiedAt: string | null;
    expiresAt: string | null;
    raw: unknown;
  } | null;
}

export interface AdminUserCourseAccess {
  id: string;
  source: string;
  status: string;
  startsAt: string;
  expiresAt: string | null;
  downloadAllowed: boolean;
  revokedAt: string | null;
  revokedReason: string | null;
  createdAt: string;
  course: { id: string; title: string; slug: string; thumbnailUrl: string | null };
}

export interface AdminUserHistoryEvent {
  id: string;
  kind: string;
  title: string;
  detail?: string | null;
  at: string;
  amount?: number | null;
  currency?: string | null;
  status?: string | null;
}

export interface AdminUserProfile {
  user: {
    id: string;
    name: string;
    username: string;
    email: string;
    avatarUrl: string | null;
    gender: string | null;
    isVerified: boolean;
    isStaff: boolean;
    planType: string;
    planExpiresAt: string | null;
    createdAt: string;
    updatedAt: string;
    onboardedAt: string | null;
    yearOfStudy: number | null;
    department: string | null;
    university: string | null;
    telegramId: string | null;
    telegramUsername: string | null;
    googleLinked: boolean;
    githubLinked: boolean;
    state: "active" | "banned" | "suspended" | string;
    bannedAt: string | null;
    bannedReason: string | null;
    bannedByName: string | null;
    suspendedAt: string | null;
    suspendedReason: string | null;
    suspendedByName: string | null;
    premiumRevokedAt: string | null;
    premiumRevokedReason: string | null;
    premiumRevokedByName: string | null;
  };
  premium: {
    active: boolean;
    planType: string;
    expiresAt: string | null;
    source: {
      kind: "subscription" | "redemption" | "manual" | "revoked" | string;
      label: string;
      detail: string | null;
      at: string;
      subscriptionId: string | null;
    } | null;
    revokedAt: string | null;
    revokeReason: string | null;
    revokedByName: string | null;
    activeSubscriptionId: string | null;
    revokedSubscription: {
      id: string;
      planName: string;
      revokedAt: string;
      revokeReason: string | null;
      revokedByName: string | null;
    } | null;
  };
  counts: {
    downloads: number;
    reviews: number;
    lists: number;
    subscriptions: number;
    courseOrders: number;
    courseAccess: number;
    certificates: number;
    supportTickets: number;
    sessions: number;
    activeSessions: number;
    approvedSubscriptions: number;
    pendingSubscriptions: number;
    approvedCourseOrders: number;
    pendingCourseOrders: number;
    activeCourseAccess: number;
    totalSpentEtb: number;
  };
  spend: { byCurrency: Record<string, number>; rows: number };
  subscriptionCounts: { total: number; approved: number; pending: number; rejected: number; revoked: number };
  orderCounts: { total: number; approved: number; pending: number; rejected: number; refunded: number };
  subscriptions: AdminUserSubscription[];
  courseOrders: AdminUserCourseOrder[];
  courseAccess: AdminUserCourseAccess[];
  redemptions: {
    id: string;
    redeemedAt: string;
    code: string;
    planName: string;
    planLabel: string;
    maxUses: number;
    usedCount: number;
  }[];
  reviews: {
    id: string;
    body: string;
    containsSpoilers: boolean;
    createdAt: string;
    upvoteCount: number;
    replyCount: number;
    course: { id: string; title: string; slug: string };
  }[];
  downloads: {
    id: string;
    createdAt: string;
    method: string;
    quality: string | null;
    lesson: { id: string; title: string } | null;
    course: { id: string; title: string; slug: string };
  }[];
  certificates: {
    id: string;
    serial: string;
    issuedAt: string;
    course: { id: string; title: string; slug: string };
  }[];
  tickets: {
    id: string;
    subject: string | null;
    status: string;
    priority: string;
    createdAt: string;
    updatedAt: string;
    lastMessageAt: string;
    repliedAt: string | null;
    _count: { messages: number };
  }[];
  sessions: {
    total: number;
    active: number;
    recent: { id: string; device: string | null; ip: string | null; active: boolean; createdAt: string }[];
  };
  history: AdminUserHistoryEvent[];
}

export interface AdminLecturerRow {
  id: string;
  name: string;
  slug: string;
  photoUrl: string | null;
  bio: string | null;
  credentials: string | null;
  courseCount: number;
  createdAt: string;
}

export interface AdminPublisherRow {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  orgType: string;
  description: string | null;
  subscribers: number;
  courseCount: number;
  createdAt: string;
}

export interface AdminCategoryRow {
  id: string;
  name: string;
  slug: string;
  icon: string;
  coverImage: string | null;
  sortOrder: number;
  /** False while a shelf is still being filled; staff see it, readers do not. */
  visible: boolean;
  courseCount: number;
  createdAt: string;
}

/**
 * Resources — cheat-sheets, roadmaps and notes.
 *
 * Short published artefacts rather than something you work through, so they
 * carry a body and an attachment list where a course carries a curriculum.
 */
export type ResourceType = "cheat-sheet" | "roadmap" | "note";

export type ResourceMediaKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "doc"
  | "sheet"
  | "slide"
  | "archive"
  | "code"
  | "link"
  | "other";

export interface ResourceMedia {
  id: string;
  kind: ResourceMediaKind;
  url: string | null;
  /** Deep link to the bot for a file too large to mirror; null when `url` is set. */
  telegramUrl?: string | null;
  fileName: string | null;
  fileSizeMb: number | null;
  caption: string | null;
  orderIndex: number;
  manifest?: ArchiveManifest | null;
}

export interface ResourceSummary {
  id: string;
  type: string;
  title: string;
  slug: string;
  summary: string | null;
  coverUrl: string | null;
  isPremium: boolean;
  isFeatured: boolean;
  readMinutes: number;
  viewCount: number;
  downloadCount: number;
  publishedAt: string;
  /** First week after publishing — drives the "New" card badge. */
  isNew?: boolean;
  category: { name: string; slug: string; icon: string } | null;
  organization: { name: string; slug: string } | null;
  lecturer: { name: string; slug: string } | null;
  tags: string[];
  mediaCount: number;
  mediaKinds: string[];
  /** Book shelf metadata — null unless `type === "book"`. */
  bookAuthor?: string | null;
  bookIsbn?: string | null;
  bookEdition?: string | null;
  bookPublisher?: string | null;
  bookYear?: number | null;
  /** Study material metadata (notes, slides, tests, mids, exams). */
  yearOfStudy?: number | null;
  courseCode?: string | null;
}

export interface ResourceDetail extends ResourceSummary {
  bodyMd: string;
  sourceUrl: string | null;
  updatedAt: string;
  media: ResourceMedia[];
  related: ResourceSummary[];
  /** True when the body/media require Premium and the viewer has none. */
  locked?: boolean;
}

export interface ResourceList {
  total: number;
  results: ResourceSummary[];
  /** Whole-library totals per type, so the tab chips don't move when you filter. */
  counts: Record<string, number>;
  /** Categories that actually hold a resource — /categories is course-driven. */
  categories: { name: string; slug: string; icon: string; count: number }[];
}

export interface AdminResourceRow {
  id: string;
  type: string;
  title: string;
  slug: string;
  summary: string | null;
  coverUrl: string | null;
  isPremium: boolean;
  isFeatured: boolean;
  viewCount: number;
  downloadCount: number;
  mediaCount: number;
  isEmpty: boolean;
  categoryName: string | null;
  categoryIcon: string | null;
  lecturerName: string | null;
  organizationName: string | null;
  tags: string[];
  publishedAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface AdminResourceMedia {
  id?: string;
  kind: ResourceMediaKind;
  url: string;
  fileName: string;
  fileSizeMb: number | null;
  caption: string;
  orderIndex?: number;
}

export interface AdminResourceDetail {
  id: string;
  type: string;
  title: string;
  slug: string;
  summary: string;
  bodyMd: string;
  coverUrl: string | null;
  categoryName: string;
  lecturerName: string;
  organizationName: string;
  tags: string[];
  isPremium: boolean;
  isFeatured: boolean;
  sourceUrl: string;
  readMinutes: number;
  bookAuthor?: string;
  bookIsbn?: string;
  bookEdition?: string;
  bookPublisher?: string;
  bookYear?: number | null;
  yearOfStudy?: number | null;
  courseCode?: string;
  viewCount: number;
  downloadCount: number;
  publishedAt: string;
  updatedAt: string;
  deletedAt: string | null;
  media: AdminResourceMedia[];
}

/** A published legal document, as served by the public GET /legal. */
export interface LegalDoc {
  type: string;
  title: string;
  version: string;
  bodyMd: string;
  changeSummary: string | null;
  requiresAcceptance: boolean;
  effectiveAt: string;
  updatedAt: string;
}

export interface PendingLegalDoc {
  type: string;
  title: string;
  version: string;
  changeSummary: string | null;
  effectiveAt: string;
  updatedAt: string;
  /** Set when the document changed after this user had already agreed to it. */
  previousVersion: string | null;
  previousAcceptedAt: string | null;
}

export interface AcceptedLegalDoc {
  type: string;
  title: string;
  version: string;
  acceptedAt: string;
}

export interface LegalStatus {
  pending: PendingLegalDoc[];
  accepted: AcceptedLegalDoc[];
}

export interface AdminLegalRow {
  id: string;
  type: string;
  title: string;
  customTitle: string | null;
  version: string;
  bodyMd: string;
  changeSummary: string | null;
  requiresAcceptance: boolean;
  effectiveAt: string;
  updatedAt: string;
  updatedBy: string | null;
  acceptedCurrent: number;
  acceptedAnyVersion: number;
  eligibleUsers: number;
}

export interface AdminLesson {
  id?: string;
  title: string;
  type: string;
  durationSec: number;
  videoUrl: string | null;
  isPreview: boolean;
  fileUrl?: string | null;
  fileLabel?: string | null;
  fileSizeMb?: number | null;
}

export interface AdminSection {
  id?: string;
  title: string;
  lessons: AdminLesson[];
}

export interface AdminCourseDetail {
  id: string;
  title: string;
  slug: string;
  description: string;
  categoryNames: string[];
  levelName: string | null;
  /** The form's real value — one entry per teacher, in credited order. */
  lecturerNames: string[];
  /** First credit, still sent by the API so an older form keeps working. */
  lecturerName: string | null;
  organizationName: string | null;
  language: string;
  originalPrice: number | null;
  price: number | null;
  isPremium: boolean;
  isFeatured: boolean;
  contentType: string;
  tags: string[];
  audience: string[];
  prerequisites: string | null;
  thumbnailUrl: string | null;
  bannerUrl: string | null;
  previewVideoUrl: string | null;
  sections: AdminSection[];
}

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  email: string;
  avatarUrl: string | null;
  gender: string | null;
  isVerified: boolean;
  isStaff: boolean;
  planType: "free" | "premium";
  planExpiresAt: string | null;
  /** True only when a numeric Telegram id is bound by the signed bot link. */
  telegramLinked?: boolean;
  telegramUsername: string | null;
  onboardedAt?: string | null;
  interests?: string[];
  /** Optional study profile: drives the "For your year" shelf. */
  yearOfStudy?: number | null;
  department?: string | null;
  university?: string | null;
  memberSince: string;
  hasGoogle: boolean;
  hasGithub?: boolean;
  hasPassword: boolean;
  pendingPayment: { id: string; planName: string; paymentMethod: string; amount: number } | null;
  settings: { autoplayNext?: boolean; previewAutoplay?: boolean } | null;
  privacy: Record<string, string> | null;
  stats: { downloaded: number; saved: number; liked: number; lists: number; reviews: number };
  sessions: { id: string; device: string | null; ip: string | null; active: boolean; createdAt: string }[];
}

export interface TelegramLinkStatus {
  linked: boolean;
  telegramId: string | null;
  username: string | null;
  botUsername: string;
  expiresInMinutes: number;
}

/** Response from the one-tap connect button; the token is single-use. */
export interface TelegramLinkToken {
  link: string;
  expiresInMinutes: number;
}

export interface UserStats {
  engagedTotal: number;
  ratingDistribution: { stars: number; count: number }[];
  monthlyDownloads: { month: string; count: number }[];
  categoryCounts: { label: string; count: number }[];
  instructorCounts: { label: string; count: number }[];
  languageCounts: { label: string; count: number }[];
  topInstructors: { name: string; count: number; photoUrl: string | null }[];
  contentTypeBreakdown: { label: string; count: number; pct: number }[];
  difficultyBreakdown: { label: string; count: number; pct: number }[];
  yourWeek: { day: string; count: number }[];
  watchlistGrowth: { month: string; count: number }[];
  topTags: { label: string; count: number }[];
  pathProgress: { id: string; title: string; coverUrl: string | null; inLibrary: number; downloaded: number; total: number; pct: number }[];
  hasGoogle: boolean;
  hasPassword: boolean;
  emailVerified: boolean;
}

// --- Telegram bridge (admin) ------------------------------------------------

export interface AdminTelegramFile {
  id: string;
  fileName: string | null;
  fileSizeMb: number | null;
  partIndex: number;
  chatUsername: string | null;
  messageId: string;
  hasFileId: boolean;
  createdAt: string;
}

/** Files parsed into modules by filename, the way the bot delivers them. */
export interface AdminTelegramModule {
  title: string | null;
  order: number;
  sizeMb: number;
  files: AdminTelegramFile[];
}

export interface AdminTelegramConsole {
  configured: boolean;
  online: boolean;
  username: string | null;
  error: string | null;
  courses: number;
  linkedFiles: number;
  pairedUsers: number;
  downloads: number;
  recent: { at: string; kind: string; detail: string }[];
  /** Whether *this* operator's account is bound to a Telegram user. */
  paired: boolean;
  telegramUsername: string | null;
  pairingLink: string;
  forwarded: { fileName: string | null; fileSizeMb: number | null; at: string } | null;
}

export interface AdminGuardFinding {
  kind: "shortcut" | "telegram-link" | "promo" | "ad-name";
  entry: string;
  url?: string;
  detail?: string;
}

export interface AdminGuardRow {
  kind: "course" | "resource";
  id: string;
  title: string;
  slug: string;
  fileName: string | null;
  status: string;
  findings: AdminGuardFinding[];
  scannedAt: string | null;
  reviewNeeded: boolean;
  action: string | null;
  entries: string[];
}

export interface AdminGuardSummary {
  vaultConfigured: boolean;
  vaultTarget: "channel" | "admin-dm" | "off";
  maxMb: number;
  courses: Record<string, number>;
  resources: Record<string, number>;
  vault: { covered: number; total: number };
  /** Rows that need a person: flagged, or cleaned with residual findings. */
  review: AdminGuardRow[];
  flagged: AdminGuardRow[];
}

export interface AdminGuardRun {
  vaulted: number;
  scanned: number;
  flagged: number;
  cleaned: number;
  /** Media/unsupported rows cleared in bulk before the batch. */
  classified: number;
  skipped: number;
  vaultConfigured: boolean;
  results: {
    kind: "course" | "resource";
    id: string;
    name: string;
    status: string;
    findings: number;
  }[];
}

export interface AdminTelegramImportResult {
  files: number;
  created: number;
  updated: number;
  skipped: number;
  unreadable: number;
  totalMb: number;
  modules: { title: string; parts: number }[];
}

export interface AdminTelegramAttachResult {
  attached: boolean;
  created: boolean;
  fileName: string | null;
  fileSizeMb: number | null;
}

export interface ReleaseNote {
  id: string;
  version: string;
  title: string;
  body: string;
  published: boolean;
  publishedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface Promotion {
  id: string;
  kind: "promo" | "ad";
  title: string;
  body: string | null;
  imageUrl: string | null;
  linkUrl: string | null;
  ctaLabel: string | null;
  placement: string;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  frequencyHours: number;
  views: number;
  clicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface BotLink {
  id: string;
  label: string;
  url: string;
  kind: "telegram" | "external" | "internal";
  action: "join" | "view" | "open";
  chatRef: string | null;
  requireJoin: boolean;
  enabled: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** Resolved URL: internal paths already carry the app origin. */
  href: string;
  /** Whether this link can be used as a gate at all. */
  checkable: boolean;
}

export interface BotLinksHealth {
  links: Array<{ id: string; label: string; chatRef: string | null; ok: boolean; detail?: string }>;
}

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  deepLink: string | null;
  read: boolean;
  createdAt: string;
}
