import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'push.dart';

/// Keeps the unread badge and the local "something new" notifications in sync.
///
/// The server stores the bell feed; this controller polls it while the app is
/// running (and again on resume) so the header badge is current and a new item
/// raises a system notification. It also watches the public `latest` rail for
/// a course slug it has not seen, which is what makes a new drop noticeable
/// without a push service.
class NotificationsController extends ChangeNotifier
    with WidgetsBindingObserver {
  NotificationsController._();
  static final NotificationsController instance = NotificationsController._();

  static const _seenCoursesKey = 'syncourse:seenNewCourses';

  int _unread = 0;
  List<Map<String, dynamic>> _rows = const [];
  String? _lastTopId;
  Timer? _feedTimer;
  Timer? _courseTimer;
  bool _started = false;
  bool _busy = false;
  bool _coursesBusy = false;

  int get unread => _unread;
  List<Map<String, dynamic>> get rows => _rows;

  Future<void> start() async {
    if (_started) return;
    _started = true;
    WidgetsBinding.instance.addObserver(this);
    await PushNotifications.instance.init();
    await PushNotifications.instance.requestPermission();
    unawaited(PushNotifications.instance.openLaunchTarget());
    await _loadFeed(notify: false);
    await _checkNewCourses(notify: false);
    _feedTimer = Timer.periodic(
      const Duration(minutes: 2),
      (_) => _loadFeed(notify: true),
    );
    _courseTimer = Timer.periodic(
      const Duration(minutes: 30),
      (_) => _checkNewCourses(notify: true),
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(_loadFeed(notify: true));
      unawaited(_checkNewCourses(notify: true));
    }
  }

  @override
  void dispose() {
    _feedTimer?.cancel();
    _courseTimer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  /// A screen that already fetched the feed can hand it over instead of making
  /// the controller ask again.
  void applyFeed(Map<String, dynamic> feed) {
    final rows = ((feed['notifications'] as List?) ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
    _rows = rows;
    _unread = (feed['unread'] as num?)?.toInt() ??
        rows.where((r) => r['read'] != true).length;
    if (rows.isNotEmpty) _lastTopId = rows.first['id'] as String?;
    notifyListeners();
  }

  void markAllReadLocal() {
    if (_unread == 0) return;
    _unread = 0;
    _rows = _rows.map((r) => {...r, 'read': true}).toList();
    notifyListeners();
  }

  void markReadLocal(String id) {
    Map<String, dynamic>? row;
    for (final r in _rows) {
      if (r['id'] == id) {
        row = r;
        break;
      }
    }
    if (row == null || row['read'] == true) return;
    _unread = (_unread - 1).clamp(0, 999);
    _rows = _rows.map((r) => r['id'] == id ? {...r, 'read': true} : r).toList();
    notifyListeners();
  }

  Future<void> refresh({bool notify = false}) async {
    await _loadFeed(notify: notify);
    await _checkNewCourses(notify: notify);
  }

  Future<void> _loadFeed({required bool notify}) async {
    if (_busy) return;
    _busy = true;
    try {
      if (await Api.loadToken() == null) {
        if (_unread != 0 || _rows.isNotEmpty) {
          _unread = 0;
          _rows = const [];
          notifyListeners();
        }
        return;
      }
      final feed = await Api.notifications();
      final rows = ((feed['notifications'] as List?) ?? [])
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      final unread = (feed['unread'] as num?)?.toInt() ??
          rows.where((r) => r['read'] != true).length;
      final topId = rows.isNotEmpty ? rows.first['id'] as String? : null;
      // Only an item that arrived after the last poll is "new"; the first load
      // is a baseline, not a burst of notifications.
      final fresh = _lastTopId != null && topId != null && topId != _lastTopId;
      _lastTopId = topId ?? _lastTopId;
      _rows = rows;
      _unread = unread;
      notifyListeners();
      if (notify && fresh && rows.isNotEmpty) {
        final top = rows.first;
        await PushNotifications.instance.show(
          title: (top['title'] as String?)?.trim().isNotEmpty == true
              ? top['title'] as String
              : 'Syncourse',
          body: (top['body'] as String?)?.trim().isNotEmpty == true
              ? top['body'] as String
              : 'Something new is waiting for you.',
          payload: top['deepLink'] as String?,
        );
      }
    } on ApiException catch (e) {
      // Signed out or suspended: clear the badge instead of keeping a stale one.
      if (e.status == 401 || e.status == 403) {
        _unread = 0;
        _rows = const [];
        _lastTopId = null;
        notifyListeners();
      }
    } catch (_) {
      // Offline: keep the last known badge rather than claiming "all read".
    } finally {
      _busy = false;
    }
  }

  Future<void> _checkNewCourses({required bool notify}) async {
    if (_coursesBusy) return;
    _coursesBusy = true;
    try {
      final feed = await Api.home();
      final newCourses = feed.latest.where((c) => c.isNew).toList();
      if (newCourses.isEmpty) return;
      final prefs = await SharedPreferences.getInstance();
      final known = prefs.containsKey(_seenCoursesKey);
      final seen = (prefs.getStringList(_seenCoursesKey) ?? const []).toSet();
      final unseen = newCourses.where((c) => !seen.contains(c.slug)).toList();
      final next = <String>[
        ...newCourses.map((c) => c.slug),
        ...seen.where((s) => !newCourses.any((c) => c.slug == s)),
      ];
      await prefs.setStringList(
        _seenCoursesKey,
        next.take(120).toList(growable: false),
      );
      if (!known || !notify || unseen.isEmpty) return;
      final title = unseen.length == 1
          ? 'New course: ${unseen.first.title}'
          : '${unseen.length} new courses on Syncourse';
      final body = unseen.length == 1
          ? 'Tap to open it.'
          : unseen.take(3).map((c) => c.title).join(', ');
      await PushNotifications.instance.show(
        title: title,
        body: body,
        payload: '/courses/${unseen.first.slug}',
      );
    } catch (_) {
      // Home is public; a failure here must not disturb the reader.
    } finally {
      _coursesBusy = false;
    }
  }
}
