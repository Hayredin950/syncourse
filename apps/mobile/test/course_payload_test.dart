import 'package:flutter_test/flutter_test.dart';
import 'package:syncourse/models.dart';

void main() {
  test('a locked course payload keeps module data without a file id', () {
    final course = CourseDetail.fromJson({
      'id': 'c1',
      'title': 'Locked pack',
      'slug': 'locked-pack',
      'description': '',
      'level': 'All Levels',
      'language': 'English',
      'ratingAvg': 4.5,
      'ratingCount': 2,
      'enrollmentCount': 3,
      'lessonCount': 4,
      'durationMin': 10.0,
      'isPremium': true,
      // The server embeds the live lock state in the course payload, so the
      // first frame cannot treat a locked pack as downloadable.
      'access': {
        'canDownload': false,
        'reason': 'locked',
        'extraDownloadEtb': 149,
        'extraDownloadOffered': true,
      },
      'telegramFiles': [
        {
          'id': null,
          'moduleTitle': 'Module A',
          'moduleOrder': 1,
          'partIndex': 1,
          'fileName': null,
          'fileSizeMb': 120.0,
          'chatUsername': null,
          'caption': null,
          'manifest': {
            'entryCount': 3,
            'totalBytes': 1024,
            'truncated': false,
            'entries': <Map<String, dynamic>>[],
            'kinds': <Map<String, dynamic>>[],
          },
        },
      ],
    });

    expect(course.access?['canDownload'], false);
    expect(course.telegramFiles.single.id, '');
    expect(course.telegramFiles.single.fileName, isNull);
    expect(course.telegramFiles.single.chatUsername, isNull);
    expect(course.telegramFiles.single.moduleTitle, 'Module A');
    expect(course.telegramFiles.single.manifest?.entryCount, 3);
  });

  test('early access instant parses from the course payload', () {
    final course = CourseDetail.fromJson({
      'id': 'c2',
      'title': 'Free soon',
      'slug': 'free-soon',
      'description': '',
      'level': 'All Levels',
      'language': 'English',
      'ratingAvg': 0,
      'ratingCount': 0,
      'enrollmentCount': 0,
      'lessonCount': 0,
      'durationMin': 0.0,
      'isPremium': false,
      'earlyAccessUntil': '2026-12-10T09:00:00.000Z',
    });

    expect(course.earlyAccessUntil, isNotNull);
    expect(course.earlyAccessUntil?.toUtc().day, 10);
  });
}
