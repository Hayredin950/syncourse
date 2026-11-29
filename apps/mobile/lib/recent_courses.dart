import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';

/// The courses this device opened recently — the web's "Jump back in" shelf.
///
/// The web keeps this in `localStorage`; the desktop app keeps it in
/// `SharedPreferences`. It is a [ValueNotifier] so the home rail updates the
/// moment a card is tapped, without the tab having to reload.
class RecentCourses {
  RecentCourses._();

  static const _key = 'syncourse:recentCourses';
  static const _max = 12;

  static final ValueNotifier<List<CourseSummary>> notifier =
      ValueNotifier<List<CourseSummary>>(const []);
  static bool _loaded = false;

  static Future<void> init() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getStringList(_key) ?? const [];
      notifier.value = raw.map(_decode).whereType<CourseSummary>().toList();
    } catch (_) {
      notifier.value = const [];
    }
  }

  static Future<void> remember(CourseSummary course) async {
    final next = <CourseSummary>[
      course,
      ...notifier.value.where((c) => c.slug != course.slug),
    ].take(_max).toList();
    notifier.value = next;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setStringList(_key, next.map(_encode).toList());
    } catch (_) {
      // The rail still works for this session if storage is unavailable.
    }
  }

  static Future<void> clear() async {
    notifier.value = const [];
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(_key);
    } catch (_) {}
  }

  static String _encode(CourseSummary c) => jsonEncode({
        'id': c.id,
        'title': c.title,
        'slug': c.slug,
        'level': c.level,
        'thumbnailUrl': c.thumbnailUrl,
        'ratingAvg': c.ratingAvg,
        'ratingCount': c.ratingCount,
        'lessonCount': c.lessonCount,
        'durationMin': c.durationMin,
        'isPremium': c.isPremium,
        'contentType': c.contentType,
      });

  static CourseSummary? _decode(String raw) {
    try {
      final m = jsonDecode(raw) as Map<String, dynamic>;
      return CourseSummary(
        id: m['id'] as String,
        title: m['title'] as String,
        slug: m['slug'] as String,
        level: m['level'] as String? ?? 'All Levels',
        thumbnailUrl: m['thumbnailUrl'] as String?,
        ratingAvg: (m['ratingAvg'] as num?)?.toDouble() ?? 0,
        ratingCount: (m['ratingCount'] as num?)?.toInt() ?? 0,
        enrollmentCount: 0,
        lessonCount: (m['lessonCount'] as num?)?.toInt() ?? 0,
        durationMin: (m['durationMin'] as num?)?.toDouble() ?? 0,
        isPremium: m['isPremium'] as bool? ?? false,
        contentType: m['contentType'] as String? ?? 'course',
      );
    } catch (_) {
      return null;
    }
  }
}
