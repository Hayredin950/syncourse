import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';

const apiBase = String.fromEnvironment(
  'API_URL',
  // A release build talks to production unless the build passes
  // --dart-define=API_URL=… ; the old localhost default made every installed
  // app look broken because it pointed at the phone itself.
  defaultValue: 'https://syncourse-api-wqif.onrender.com',
);

class ApiException implements Exception {
  final int status;
  final String message;
  ApiException(this.status, this.message);
  @override
  String toString() => message;
}

class Api {
  /// The compile-time base in production. Tests point this at a local server so
  /// the widgets can be exercised against known payloads without a deployment.
  static String baseUrl = apiBase;

  static String? _token;

  static Future<void> setToken(String? token) async {
    _token = token;
    final prefs = await SharedPreferences.getInstance();
    if (token == null) {
      await prefs.remove('syncourse_token');
    } else {
      await prefs.setString('syncourse_token', token);
    }
  }

  static Future<String?> loadToken() async {
    if (_token != null) return _token;
    final prefs = await SharedPreferences.getInstance();
    _token = prefs.getString('syncourse_token');
    return _token;
  }

  static Future<dynamic> request(
    String path, {
    String method = 'GET',
    Map<String, dynamic>? body,
  }) async {
    final token = await loadToken();
    final uri = Uri.parse('$baseUrl/api$path');
    final headers = <String, String>{
      'Content-Type': 'application/json',
      if (token != null) 'Authorization': 'Bearer $token',
    };
    late http.Response res;
    switch (method) {
      case 'POST':
        res = await http.post(uri,
            headers: headers, body: jsonEncode(body ?? {}));
        break;
      case 'PATCH':
        res = await http.patch(uri,
            headers: headers, body: jsonEncode(body ?? {}));
        break;
      case 'DELETE':
        res = await http.delete(uri, headers: headers);
        break;
      default:
        res = await http.get(uri, headers: headers);
    }
    final data = res.body.isEmpty ? null : jsonDecode(res.body);
    if (res.statusCode >= 400) {
      final msg = data is Map && data['message'] is String
          ? data['message'] as String
          : 'Request failed (${res.statusCode})';
      throw ApiException(res.statusCode, msg);
    }
    return data;
  }

  static Future<dynamic> get(String path) => request(path);
  static Future<dynamic> post(String path, [Map<String, dynamic>? body]) =>
      request(path, method: 'POST', body: body);
  static Future<dynamic> patch(String path, [Map<String, dynamic>? body]) =>
      request(path, method: 'PATCH', body: body);
  static Future<dynamic> delete(String path) => request(path, method: 'DELETE');

  // --- auth ---
  /// Which external sign-in providers the server can start. The app uses this
  /// so the Google button is only a promise the API can keep.
  static Future<Map<String, dynamic>> authProviders() async {
    final d = await get('/auth/providers');
    return d as Map<String, dynamic>;
  }

  static Future<void> login(String email, String password) async {
    final data =
        await post('/auth/login', {'email': email, 'password': password});
    await setToken(data['accessToken'] as String);
  }

  /// Create an account. Returns true when the server wants the emailed code
  /// before the account can be used; false when registration already signed
  /// the reader in (the development auto-verify path).
  static Future<bool> register(
      String name, String email, String password) async {
    final data = await post('/auth/register', {
      'name': name,
      'email': email,
      'password': password,
    });
    final token = data['accessToken'];
    if (token is String && token.isNotEmpty) {
      await setToken(token);
      return false;
    }
    return data['requiresVerification'] == true;
  }

  /// Native Google sign-in: trade the account picker's ID token for a session.
  static Future<void> googleIdToken(String idToken) async {
    final data = await post('/auth/google/id-token', {'idToken': idToken});
    await setToken(data['accessToken'] as String);
  }

  static Future<void> logout() => setToken(null);

  /// Upload a picked image as a data URL and return the hosted URL. The web
  /// avatar flow posts the same payload to the same endpoint.
  static Future<String> uploadImage(String dataUrl) async {
    final d = await post('/images/upload', {'dataUrl': dataUrl});
    return d['url'] as String;
  }

  /// Confirm a freshly registered account with the emailed 6-digit code. The
  /// server returns a session, so the reader is signed in once it succeeds.
  static Future<void> verifyEmail(String email, String code) async {
    final data = await post('/auth/verify', {'email': email, 'code': code});
    await setToken(data['accessToken'] as String);
  }

  static Future<void> resendVerification(String email) =>
      post('/auth/resend-verification', {'email': email});

  /// Password reset, step 1: email a 6-digit code.
  static Future<void> forgotPassword(String email) =>
      post('/auth/forgot-password', {'email': email});

  /// Password reset, step 2: trade the code for a short-lived reset token.
  static Future<String> verifyReset(String email, String code) async {
    final d = await post('/auth/verify-reset', {'email': email, 'code': code});
    return d['resetToken'] as String;
  }

  /// Password reset, step 3: set the new password using that token.
  static Future<void> resetPassword(String token, String password) =>
      post('/auth/reset-password', {'token': token, 'password': password});

  /// The public half of a profile, filtered by the owner's privacy switches.
  static Future<Map<String, dynamic>> publicProfile(String username) async {
    final d = await get('/users/u/${Uri.encodeComponent(username)}');
    return Map<String, dynamic>.from(d as Map);
  }

  /// A published legal document. The text is public; consent is not.
  static Future<Map<String, dynamic>?> legalDoc(String type) async {
    final d = await get('/legal?type=${Uri.encodeComponent(type)}');
    final list = (d as List?) ?? const [];
    for (final e in list) {
      if (e is Map && e['type'] == type) {
        return Map<String, dynamic>.from(e);
      }
    }
    return null;
  }

  /// Where the signed-in reader stands with each legal document.
  static Future<Map<String, dynamic>> legalStatus() async {
    final d = await get('/legal/pending');
    return Map<String, dynamic>.from(d as Map);
  }

  /// Record agreement to one or more documents. Returns the fresh standing.
  static Future<Map<String, dynamic>> acceptLegal(List<String> types) async {
    final d = await post('/legal/accept', {'types': types, 'source': 'mobile'});
    return Map<String, dynamic>.from(d as Map);
  }

  /// Follow or unfollow a reader. Returns the new state.
  static Future<bool> toggleFollow(String userId) async {
    final d = await post('/users/$userId/follow', {});
    return d['following'] == true;
  }

  /// Public support contacts, edited by the operator in the admin console.
  /// The app must never ship its own copy of the address.
  static Future<Map<String, dynamic>> supportSettings() async {
    final d = await get('/support/settings');
    return d as Map<String, dynamic>;
  }

  static Future<UserProfile> me() async {
    final d = await get('/users/me');
    return UserProfile.fromJson(d);
  }

  /// Finish or skip the welcome flow. Safe to call more than once.
  static Future<void> completeOnboarding(List<String> interests) =>
      post('/users/me/onboarding', {'interests': interests});

  /// Bell feed: unread count plus the newest rows.
  static Future<Map<String, dynamic>> notifications() async {
    final d = await get('/notifications');
    return Map<String, dynamic>.from(d as Map);
  }

  static Future<void> markNotificationsRead([String? id]) =>
      post(id == null ? '/notifications/read' : '/notifications/read/$id');

  // --- feature gates ---
  /// What this viewer may see, plus one unseen release notice. Public on the
  /// server so signed-out visitors hide unfinished shelves too; the bearer
  /// token, when present, adds staff previews and the release.
  static Future<FeatureCatalog> features() async {
    final d = await get('/features');
    return FeatureCatalog.fromJson(Map<String, dynamic>.from(d as Map));
  }

  static Future<void> markFeatureReleaseSeen(String id) =>
      post('/features/releases/${Uri.encodeComponent(id)}/seen', {});

  /// Staff console: every registered feature, including admin-only ones.
  static Future<List<FeatureRecord>> adminFeatures() async {
    final d = await get('/admin/features');
    return ((d as List?) ?? const [])
        .map((e) => FeatureRecord.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
  }

  /// Flip one feature between `admin`, `public` and `off`. The API enforces
  /// that the caller is staff and records the change in the audit log.
  static Future<void> setFeatureStage(String key, String stage) =>
      patch('/admin/features/${Uri.encodeComponent(key)}', {'stage': stage});

  /// Public "What's new" feed.
  static Future<List<Map<String, dynamic>>> updates() async {
    final d = await get('/updates');
    final rows = (d as Map)['updates'] as List? ?? [];
    return rows.map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  /// Active house banners for one placement.
  static Future<List<Map<String, dynamic>>> promotions(String placement) async {
    final d = await get('/promotions?placement=$placement');
    return (d as List? ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
  }

  /// Count a promotion impression or tap. Both are best-effort.
  static Future<void> promotionView(String id) => post('/promotions/$id/view');
  static Future<void> promotionClick(String id) =>
      post('/promotions/$id/click');

  /// Link state for this account. Poll this; it never mints a token.
  static Future<Map<String, dynamic>> telegramLink() async {
    final d = await get('/telegram/link');
    return Map<String, dynamic>.from(d as Map);
  }

  /// Mint a single-use connect link. Call on the button tap, not on a poll.
  static Future<Map<String, dynamic>> telegramLinkToken() async {
    final d = await post('/telegram/link');
    return Map<String, dynamic>.from(d as Map);
  }

  /// Remove the numeric link. The old Telegram account loses bot downloads.
  static Future<void> unlinkTelegram() => delete('/telegram/link');

  static Future<void> unlinkGoogle() => post('/users/me/unlink-google');

  static Future<void> unlinkGithub() => post('/users/me/unlink-github');

  /// "For your year" — courses and study material for the reader's profile.
  static Future<Map<String, dynamic>> forYear({int limit = 10}) async =>
      await get('/recommendations/for-year?limit=$limit')
          as Map<String, dynamic>;

  /// Raw bytes for an authenticated file (receipt and certificate PDFs), which
  /// `request` cannot return because it expects JSON.
  static Future<List<int>> downloadBytes(String path) async {
    final token = await loadToken();
    final uri = Uri.parse('$baseUrl/api$path');
    final res = await http.get(uri, headers: {
      if (token != null) 'Authorization': 'Bearer $token',
    });
    if (res.statusCode >= 400) {
      throw ApiException(
          res.statusCode, 'Could not download the file (${res.statusCode})');
    }
    return res.bodyBytes;
  }

  // --- catalog ---
  static Future<HomeFeed> home() async {
    final d = await get('/home');
    return HomeFeed.fromJson(d);
  }

  static Future<List<CourseSummary>> browse({
    String? sort,
    String? category,
    String? contentType,
    String? level,
    String? lecturer,
    String? organization,
    num? minRating,
    String? premium,
    List<String> tags = const [],
    String? query,
    int limit = 60,
    int offset = 0,
  }) async {
    final page = await browsePage(
      sort: sort,
      category: category,
      contentType: contentType,
      level: level,
      lecturer: lecturer,
      organization: organization,
      minRating: minRating,
      premium: premium,
      tags: tags,
      query: query,
      limit: limit,
      offset: offset,
    );
    return page.results;
  }

  /// Browse with the server's real total, so the header can say how many
  /// courses a filter combination holds and "load more" knows when to stop.
  static Future<
          ({int total, Map<String, int> counts, List<CourseSummary> results})>
      browsePage({
    String? sort,
    String? category,
    String? contentType,
    String? level,
    String? lecturer,
    String? organization,
    num? minRating,
    String? premium,
    List<String> tags = const [],
    String? query,
    int limit = 60,
    int offset = 0,
  }) async {
    final parts = <String>[
      'limit=$limit',
      if (offset > 0) 'offset=$offset',
      if (sort != null) 'sort=$sort',
      if (category != null) 'category=${Uri.encodeQueryComponent(category)}',
      if (contentType != null)
        'contentType=${Uri.encodeQueryComponent(contentType)}',
      if (level != null) 'level=${Uri.encodeQueryComponent(level)}',
      if (lecturer != null) 'lecturer=${Uri.encodeQueryComponent(lecturer)}',
      if (organization != null)
        'organization=${Uri.encodeQueryComponent(organization)}',
      if (minRating != null) 'minRating=$minRating',
      if (premium != null) 'premium=${Uri.encodeQueryComponent(premium)}',
      if (query != null) 'q=${Uri.encodeQueryComponent(query)}',
      for (final t in tags) 'tag=${Uri.encodeQueryComponent(t)}',
    ].join('&');
    final d = await get('/courses?$parts');
    return (
      total: (d['total'] as num?)?.toInt() ?? 0,
      counts: ((d['counts'] as Map?) ?? const {})
          .map((k, v) => MapEntry('$k', (v as num?)?.toInt() ?? 0)),
      results: ((d['results'] as List?) ?? [])
          .map((e) => CourseSummary.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }

  static Future<List<CategoryRow>> categories() async {
    final d = await get('/categories');
    return ((d as List?) ?? [])
        .map((e) => CategoryRow.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// The whole category tree in one request. Books and Ethiopian material are
  /// roots in it, so the shelves share the website's taxonomy.
  static Future<List<CategoryNode>> categoryTree() async {
    final d = await get('/categories/tree');
    return ((d as List?) ?? [])
        .map((e) => CategoryNode.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
  }

  static Future<List<LecturerRow>> lecturers() async {
    final d = await get('/lecturers');
    return ((d as List?) ?? [])
        .map((e) => LecturerRow.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<Map<String, dynamic>> lecturerDetail(String slug) async =>
      await get('/lecturers/$slug') as Map<String, dynamic>;

  static Future<List<OrganizationRow>> organizations() async {
    final d = await get('/organizations');
    return ((d as List?) ?? [])
        .map((e) => OrganizationRow.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<Map<String, dynamic>> organizationDetail(String slug) async =>
      await get('/organizations/$slug') as Map<String, dynamic>;

  static Future<List<LearningPathRow>> learningPaths() async {
    final d = await get('/learning-paths');
    return ((d as List?) ?? [])
        .map((e) => LearningPathRow.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<LearningPathDetail> learningPathDetail(String id) async {
    final d = await get('/learning-paths/$id');
    return LearningPathDetail.fromJson(d as Map<String, dynamic>);
  }

  // --- resources ---
  static Future<ResourceList> resources({
    String? type,
    String? group,
    String? category,
    String? tag,
    String? query,
    String sort = 'newest',
    int limit = 40,
    int offset = 0,
  }) async {
    final parts = <String>[
      'sort=$sort',
      'limit=$limit',
      if (offset > 0) 'offset=$offset',
      if (type != null && type.isNotEmpty) 'type=$type',
      if (group != null && group.isNotEmpty) 'group=$group',
      if (tag != null && tag.isNotEmpty) 'tag=${Uri.encodeQueryComponent(tag)}',
      if (category != null && category.isNotEmpty)
        'category=${Uri.encodeQueryComponent(category)}',
      if (query != null && query.isNotEmpty)
        'q=${Uri.encodeQueryComponent(query)}',
    ].join('&');
    final d = await get('/resources?$parts');
    return ResourceList.fromJson(d as Map<String, dynamic>);
  }

  static Future<ResourceDetail> resourceDetail(String slug) async {
    final d = await get('/resources/$slug');
    return ResourceDetail.fromJson(d as Map<String, dynamic>);
  }

  static Future<void> resourceDownload(String slug) =>
      post('/resources/$slug/download');

  /// Count a lesson download (the web's `recordDownload`). Non-fatal on the
  /// caller's side: analytics must never block a file the reader already has.
  static Future<void> lessonDownload(String lessonId, String quality) =>
      post('/lessons/$lessonId/download', {'quality': quality});

  static Future<CourseDetail> courseDetail(String slug) async {
    final d = await get('/courses/$slug');
    return CourseDetail.fromJson(d);
  }

  static Future<LessonDetail> lessonDetail(String lessonId) async {
    final d = await get('/lessons/$lessonId');
    return LessonDetail.fromJson(d);
  }

  static Future<String> videoUrl(String lessonId) async {
    final d = await get('/lessons/$lessonId/video-url');
    return d['url'] as String;
  }

  /// Signed URL for one lesson attachment. Checks entitlement on the server.
  static Future<Map<String, dynamic>> lessonFileUrl(
      String lessonId, String attachmentId) async {
    final d = await get(
        '/lessons/$lessonId/file-url?attachmentId=${Uri.encodeQueryComponent(attachmentId)}');
    return d as Map<String, dynamic>;
  }

  // --- learning ---
  static Future<void> toggleSave(String slug) => post('/courses/$slug/save');
  static Future<void> toggleLike(String slug) => post('/courses/$slug/like');

  /// Rate a course once; rating again replaces the previous stars.
  static Future<Map<String, dynamic>> rateCourse(
      String courseId, int stars) async {
    final d = await post('/courses/$courseId/rate', {'stars': stars});
    return d as Map<String, dynamic>;
  }

  static Future<Review> postReview(
    String courseId,
    String body, {
    String? parentId,
    bool containsSpoilers = false,
  }) async {
    final d = await post('/courses/$courseId/reviews', {
      'body': body,
      if (parentId != null) 'parentId': parentId,
      if (containsSpoilers) 'containsSpoilers': true,
    });
    return Review.fromJson(d as Map<String, dynamic>);
  }

  /// The full thread, ten top-level reviews at a time. The course payload only
  /// carries the first page, exactly like the web's "Show all reviews".
  static Future<({int total, int page, List<Review> reviews})> listReviews(
    String courseId, {
    String sort = 'top',
    int page = 1,
  }) async {
    final d = await get(
        '/courses/${Uri.encodeComponent(courseId)}/reviews?sort=$sort&page=$page');
    return (
      total: (d['total'] as num?)?.toInt() ?? 0,
      page: (d['page'] as num?)?.toInt() ?? page,
      reviews: ((d['reviews'] as List?) ?? const [])
          .map((e) => Review.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
  }

  static Future<Review> editReview(
    String reviewId,
    String body, {
    bool? containsSpoilers,
  }) async {
    final d = await patch('/reviews/$reviewId', {
      'body': body,
      if (containsSpoilers != null) 'containsSpoilers': containsSpoilers,
    });
    return Review.fromJson(d as Map<String, dynamic>);
  }

  static Future<void> deleteReview(String reviewId) =>
      delete('/reviews/$reviewId');

  static Future<Map<String, dynamic>> upvoteReview(String reviewId) async {
    final d = await post('/discussion/$reviewId/upvote', {});
    return d as Map<String, dynamic>;
  }

  static Future<MyLearning> myLearning() async {
    final d = await get('/me/learning');
    return MyLearning.fromJson(d);
  }

  // --- search ---
  static Future<SearchResult> search(
    String q, {
    String type = 'all',
    int limit = 20,
    int offset = 0,
  }) async {
    final d = await get(
      '/search?q=${Uri.encodeQueryComponent(q)}&type=$type&limit=$limit&offset=$offset',
    );
    return SearchResult.fromJson(d as Map<String, dynamic>);
  }

  static Future<List<String>> trendingSearches() async {
    final d = await get('/search/trending');
    return ((d['trending'] as List?) ?? []).cast<String>();
  }

  /// Record that a reader opened a result, so ranking can learn which course a
  /// query actually leads to. Fire-and-forget; never surface a failure.
  static Future<void> searchClick(String query, String courseId) =>
      post('/search/click', {'query': query, 'courseId': courseId});

  // --- recommendations ---
  static Future<Map<String, dynamic>> forYou({int limit = 12}) async =>
      await get('/recommendations/for-you?limit=$limit')
          as Map<String, dynamic>;

  static Future<List<CourseSummary>> similar(
    String slug, {
    int limit = 8,
  }) async {
    final d = await get('/recommendations/similar/$slug?limit=$limit');
    return ((d['courses'] as List?) ?? [])
        .map((e) => CourseSummary.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  // --- collections ---
  static Future<List<CourseCollection>> myLists() async {
    final d = await get('/me/lists');
    return (d as List)
        .map((e) => CourseCollection.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<List<CourseCollection>> browseLists({
    String sort = 'most-saved',
    int limit = 30,
  }) async {
    final d = await get('/lists?sort=$sort&limit=$limit');
    return ((d['results'] as List?) ?? [])
        .map((e) => CourseCollection.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  static Future<CourseCollection> createList(String name,
      {String visibility = 'private'}) async {
    final d = await post('/lists', {'name': name, 'visibility': visibility});
    return CourseCollection.fromJson(d as Map<String, dynamic>);
  }

  static Future<CourseCollection> listDetail(String id) async {
    final d = await get('/lists/$id');
    return CourseCollection.fromJson(d as Map<String, dynamic>);
  }

  static Future<Map<String, dynamic>> toggleListSaved(String id) async =>
      await post('/lists/$id/save') as Map<String, dynamic>;

  static Future<CourseCollection> addListItems(
      String id, List<String> courseIds) async {
    final d = await post('/lists/$id/items', {'courseIds': courseIds});
    return CourseCollection.fromJson(d as Map<String, dynamic>);
  }

  static Future<CourseCollection> removeListItem(
      String id, String courseId) async {
    final d = await delete('/lists/$id/items/$courseId');
    return CourseCollection.fromJson(d as Map<String, dynamic>);
  }

  static Future<CourseCollection> updateList(
    String id, {
    String? name,
    String? description,
    String? visibility,
  }) async {
    final d = await patch('/lists/$id', {
      if (name != null) 'name': name,
      if (description != null) 'description': description,
      if (visibility != null) 'visibility': visibility,
    });
    return CourseCollection.fromJson(d as Map<String, dynamic>);
  }

  static Future<void> deleteList(String id) => delete('/lists/$id');

  // --- assistant ---
  static Future<AssistantStatus> assistantStatus() async {
    final d = await get('/assistant/status');
    return AssistantStatus.fromJson(d as Map<String, dynamic>);
  }

  static Future<AssistantAnswer> ask(
    String question, {
    String? courseSlug,
    List<Map<String, String>> history = const [],
  }) async {
    final d = await post('/assistant/ask', {
      'question': question,
      if (courseSlug != null) 'courseSlug': courseSlug,
      if (history.isNotEmpty) 'history': history,
    });
    return AssistantAnswer.fromJson(d as Map<String, dynamic>);
  }

  // --- account ---
  static Future<Map<String, dynamic>> stats() async =>
      await get('/users/me/stats') as Map<String, dynamic>;

  static Future<UserProfile> updateProfile(
      Map<String, dynamic> patchBody) async {
    final d = await patch('/users/me', patchBody);
    return UserProfile.fromJson(d as Map<String, dynamic>);
  }

  static Future<void> changePassword(
      String currentPassword, String newPassword) async {
    await post('/users/me/change-password', {
      'currentPassword': currentPassword,
      'newPassword': newPassword,
    });
  }

  static Future<List<Map<String, dynamic>>> receipts() async {
    final d = await get('/payments/receipts');
    return ((d as List?) ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
  }

  static Future<List<Map<String, dynamic>>> circles() async {
    final d = await get('/circles');
    return ((d as List?) ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
  }

  static Future<Map<String, dynamic>> circleDetail(String id) async =>
      await get('/circles/$id') as Map<String, dynamic>;

  static Future<Map<String, dynamic>> createCircle(
      String name, String description) async {
    final d = await post('/circles', {
      'name': name,
      if (description.trim().isNotEmpty) 'description': description.trim(),
    });
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> updateCircle(
    String id, {
    String? name,
    String? description,
  }) async {
    final d = await patch('/circles/$id', {
      if (name != null) 'name': name,
      if (description != null) 'description': description,
    });
    return d as Map<String, dynamic>;
  }

  static Future<void> deleteCircle(String id) => delete('/circles/$id');

  static Future<void> joinCircle(String id) => post('/circles/$id/join');
  static Future<void> leaveCircle(String id) => post('/circles/$id/leave');

  static Future<Map<String, dynamic>> createCirclePost(
      String circleId, String body,
      {String? courseId}) async {
    final d = await post('/circles/$circleId/posts', {
      'body': body,
      if (courseId != null && courseId.isNotEmpty) 'courseId': courseId,
    });
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> deleteCirclePost(
      String circleId, String postId) async {
    final d = await delete('/circles/$circleId/posts/$postId');
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> removeCircleMember(
      String circleId, String memberId) async {
    final d = await delete('/circles/$circleId/members/$memberId');
    return d as Map<String, dynamic>;
  }

  // --- payments ---
  static Future<List<Plan>> plans() async {
    final d = await get('/payments/plans');
    return (d as List)
        .map((e) => Plan.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// The live pass and each plan's price for this reader. Best-effort: a
  /// signed-out reader or a flaky call just means the plain price list.
  static Future<PlanStatus?> planStatus() async {
    try {
      final d = await get('/payments/plan-status');
      return PlanStatus.fromJson(Map<String, dynamic>.from(d as Map));
    } catch (_) {
      return null;
    }
  }

  /// Ask the bot to send this lesson's file link to the linked Telegram chat.
  /// This is the real delivery path; the app does not keep a local media cache.
  static Future<Map<String, dynamic>> downloadToTelegram(
      String lessonId) async {
    final d = await post('/lessons/$lessonId/download-to-telegram', {});
    return d as Map<String, dynamic>;
  }

  /// Extend Premium with a gift pass. The server claims the use atomically.
  static Future<Map<String, dynamic>> redeem(String code) async {
    final d = await post('/payments/redeem', {'code': code});
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> perks() async {
    final d = await get('/payments/perks');
    return d as Map<String, dynamic>;
  }

  /// The real per-course rules and the premium plan comparison. Every number is
  /// derived by the server from the same constants checkout charges, so the app
  /// never invents a cap, a saving or a member price.
  static Future<Map<String, dynamic>> coursePricing() async {
    final d = await get('/payments/course/pricing');
    return Map<String, dynamic>.from(d as Map);
  }

  /// This reader's live entitlement and the current price of one course.
  static Future<Map<String, dynamic>> courseAccess(String slug) async {
    final d = await get('/payments/course/${Uri.encodeComponent(slug)}/access');
    return Map<String, dynamic>.from(d as Map);
  }

  /// Start the server-priced checkout for one course. `kind` is `course`
  /// (keep it) or `extra_download` (rent until the pass ends).
  static Future<Map<String, dynamic>> courseCheckout(
      String slug, String kind) async {
    final d = await post(
        '/payments/course/${Uri.encodeComponent(slug)}/checkout',
        {'kind': kind});
    return Map<String, dynamic>.from(d as Map);
  }

  static Future<Map<String, dynamic>> courseStatus(String paymentNumber) async {
    final d = await get(
        '/payments/course/status/${Uri.encodeComponent(paymentNumber)}');
    return Map<String, dynamic>.from(d as Map);
  }

  // --- progress & certificates ---

  static Future<Map<String, dynamic>> courseProgress(String slug) async {
    final d = await get('/courses/$slug/progress');
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> setLessonProgress(
      String lessonId, bool completed) async {
    final d =
        await post('/lessons/$lessonId/progress', {'completed': completed});
    return d as Map<String, dynamic>;
  }

  /// Mark one unit of a course complete. Lessons use the lesson endpoint; this
  /// one works for both lesson courses and Telegram-archive courses.
  static Future<Map<String, dynamic>> setCourseUnitProgress(
      String slug, String unitId, bool completed) async {
    final d = await post(
        '/courses/$slug/progress', {'unitId': unitId, 'completed': completed});
    return d as Map<String, dynamic>;
  }

  static Future<Map<String, dynamic>> issueCertificate(String slug) async {
    final d = await post('/courses/$slug/certificate', {});
    return d as Map<String, dynamic>;
  }

  static Future<List<Map<String, dynamic>>> myCertificates() async {
    final d = await get('/certificates/me');
    return (d as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  /// Public record for one serial: learner, course, issue date.
  static Future<Map<String, dynamic>> verifyCertificate(String serial) async {
    final d = await get('/certificates/${Uri.encodeComponent(serial)}');
    return d as Map<String, dynamic>;
  }

  /// Signed URLs for one whole course. Premium-only on the server.
  static Future<Map<String, dynamic>> offlineManifest(String slug) async {
    final d = await get('/courses/$slug/offline-manifest');
    return d as Map<String, dynamic>;
  }

  // --- circles ---
  /// The signed-in feed: `{ followingCount, items }`. Throws a 401 when nobody
  /// is signed in, which the screen turns into its own invite panel.
  static Future<Map<String, dynamic>> activityFeed() async =>
      await get('/activity') as Map<String, dynamic>;

  static Future<List<ActivityItem>> circlesActivity() async {
    // The feed lives at /activity and returns { followingCount, items }.
    // The old /circles/activity path 404'd and the parser read a key that was
    // never sent, so the Circles tab always claimed you followed nobody.
    final d = await get('/activity');
    return ((d['items'] as List?) ?? [])
        .map((e) => ActivityItem.fromJson(e as Map<String, dynamic>))
        .toList();
  }
}
