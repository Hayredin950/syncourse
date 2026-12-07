import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:syncourse/api.dart';
import 'package:syncourse/screens/course_detail_screen.dart';
import 'package:syncourse/screens/premium_screen.dart';

/// These are render smoke tests, not a second copy of the API tests. They feed
/// the app real payload shapes from a loopback server so the premium tabs and
/// the locked/quota/early-access course panels are built at least once.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late HttpServer server;
  late Map<String, dynamic> course;
  late Map<String, dynamic> access;

  final pricing = {
    'phase': 'founding',
    'currency': 'ETB',
    'extraDownloadEtb': 149,
    'extraDownloadCap': 2,
    'extraDownloadWindowDays': 30,
    'subscriptionDownloadsPerMonth': 2,
    'purchaseAccessDays': 180,
    'memberPurchaseCap': 5,
    'bands': {'small': 99, 'normal': 149, 'big': 249},
    'ai': {'free': 5, 'member': 20, 'premium': 60},
    'earlyAccess': {'days': 7},
    'certificate': {'name': 'Certificate of completion'},
    'plans': [
      {
        'id': '1m',
        'name': 'One month',
        'durationDays': 30,
        'weeklyEtb': 46,
        'priceEtb': 199,
        'priceUsd': 3.5,
        'isBestValue': false,
        'downloadsIncluded': 2,
        'costPerIncludedCourseEtb': 100,
        'buyingSeparatelyEtb': 298,
        'savingsVsBuyingEtb': 99,
        'savingsVsMonthlyEtb': 0,
        'savingsVsMonthlyPct': 0,
        'memberDiscountPct': 10,
        'memberPriceNormalEtb': 134,
      },
      {
        'id': '6m',
        'name': 'Six months',
        'durationDays': 182,
        'weeklyEtb': 32,
        'priceEtb': 849,
        'priceUsd': 15,
        'isBestValue': true,
        'downloadsIncluded': 12,
        'costPerIncludedCourseEtb': 71,
        'buyingSeparatelyEtb': 1788,
        'savingsVsBuyingEtb': 939,
        'savingsVsMonthlyEtb': 345,
        'savingsVsMonthlyPct': 29,
        'memberDiscountPct': 20,
        'memberPriceNormalEtb': 119,
      },
    ],
    'comparison': [
      {
        'key': 'download',
        'label': 'Download course files',
        'free': {'included': true, 'text': 'Free courses only'},
        'course': {'included': true, 'text': 'That course only'},
        'premium': {'included': true, 'text': 'Any 2 courses every 30 days'},
      },
    ],
    'notes': ['Downloads reset every 30 days.'],
  };

  final plans = [
    {
      'id': '1m',
      'name': 'One month',
      'durationDays': 30,
      'weeklyEtb': 46,
      'priceEtb': 199,
      'priceUsd': 3.5,
      'isBestValue': false,
    },
    {
      'id': '6m',
      'name': 'Six months',
      'durationDays': 182,
      'weeklyEtb': 32,
      'priceEtb': 849,
      'priceUsd': 15,
      'isBestValue': true,
    },
  ];

  Map<String, dynamic> coursePayload(
    String slug, {
    required bool premium,
    required bool canDownload,
    required String reason,
    String? earlyAccessUntil,
    List<Map<String, dynamic>>? files,
  }) =>
      {
        'id': 'c_$slug',
        'title': 'Locked pack',
        'slug': slug,
        'description': 'A pack',
        'level': 'All Levels',
        'language': 'English',
        'ratingAvg': 4.5,
        'ratingCount': 2,
        'enrollmentCount': 3,
        'lessonCount': 4,
        'durationMin': 90.0,
        'isPremium': premium,
        'earlyAccessUntil': earlyAccessUntil,
        'tags': ['excel', 'finance'],
        'sections': <Map<String, dynamic>>[],
        'reviews': <Map<String, dynamic>>[],
        'ratings': {
          'avg': 4.5,
          'count': 2,
          'distribution': <String, dynamic>{},
        },
        'access': {
          'canDownload': canDownload,
          'reason': reason,
          'owned': false,
          'premiumActive': premium && !canDownload,
          'quota': reason == 'quota'
              ? {'used': 2, 'limit': 2, 'remaining': 0}
              : null,
          'extraDownloadOffered': true,
          'extraDownloadEtb': 149,
          'memberPriceEtb': 134,
          'memberDiscountPct': 10,
          'extraDownloads': {'used': 0, 'limit': 2},
          'memberPurchases': {'used': 0, 'limit': 5},
        },
        'telegramFiles': files ??
            [
              {
                'id': canDownload ? 'file_a' : null,
                'moduleTitle': 'Module A',
                'moduleOrder': 1,
                'partIndex': 1,
                'fileName': canDownload ? 'module-a.zip' : null,
                'fileSizeMb': 120.0,
                'chatUsername': canDownload ? 'syncourse_bot' : null,
                'manifest': {
                  'entryCount': 3,
                  'totalBytes': 1048576,
                  'truncated': false,
                  'entries': <Map<String, dynamic>>[],
                  'kinds': [
                    {'label': 'video', 'count': 2, 'bytes': 900000},
                  ],
                },
              },
            ],
      };

  Future<void> json(HttpRequest req, Object body) async {
    req.response.headers.contentType = ContentType.json;
    req.response.write(jsonEncode(body));
    await req.response.close();
  }

  setUpAll(() async {
    // flutter_test replaces HttpClient with a 400 mock; these tests need the
    // loopback server, so drop that override for this file.
    HttpOverrides.global = null;
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    Api.baseUrl = 'http://127.0.0.1:${server.port}';
    server.listen((req) async {
      final path = req.uri.path;
      if (path == '/api/payments/course/pricing') return json(req, pricing);
      if (path == '/api/payments/plans') return json(req, plans);
      if (path == '/api/payments/plan-status') {
        return json(req, {'active': null, 'quotes': <Map<String, dynamic>>[]});
      }
      if (path == '/api/payments/tikur/config') {
        return json(req, {
          'enabled': true,
          'businessName': 'Syncourse',
          'rails': <String, dynamic>{},
        });
      }
      if (path == '/api/home') {
        return json(req, {'trending': <Map<String, dynamic>>[]});
      }
      if (path == '/api/courses/locked-pack') {
        return json(req, course);
      }
      if (path == '/api/courses/locked-pack/progress') {
        return json(req, <String, dynamic>{});
      }
      if (path == '/api/payments/course/locked-pack/access') {
        return json(req, {
          'price': {
            'tier': 'normal',
            'priceEtb': 149,
            'extraDownloadEtb': 149,
            'extraDownloadOffered': true,
            'memberPrices': <String, dynamic>{},
            'phase': 'founding',
          },
          'access': access,
        });
      }
      if (path.startsWith('/api/recommendations/similar/')) {
        return json(req, {'courses': <Map<String, dynamic>>[]});
      }
      req.response.statusCode = 404;
      await req.response.close();
    });
  });

  tearDownAll(() async {
    await server.close(force: true);
  });

  setUp(() async {
    SharedPreferences.setMockInitialValues({'syncourse_token': 'token'});
    await Api.setToken('token');
    course = coursePayload('locked-pack',
        premium: true, canDownload: false, reason: 'locked');
    access = Map<String, dynamic>.from(course['access'] as Map);
  });

  testWidgets('premium switches between Plans, Compare and Included',
      (tester) async {
    // A tall surface keeps the long ListView children built, so the assertions
    // are about what the screen renders, not about the test viewport.
    tester.view.physicalSize = const Size(1200, 5000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    // Real HTTP only completes in the real async zone, so let the screen load
    // its fixtures inside runAsync before pumping the frame that renders them.
    await tester.runAsync(() async {
      await tester.pumpWidget(const MaterialApp(home: PremiumScreen()));
      await Future<void>.delayed(const Duration(milliseconds: 900));
    });
    await tester.pump();

    expect(find.text('Plans'), findsOneWidget);
    expect(find.text('Compare'), findsOneWidget);
    expect(find.text('Included'), findsOneWidget);
    expect(find.text('Six months', skipOffstage: false), findsWidgets);

    await tester.tap(find.text('Compare'));
    await tester.pumpAndSettle();
    expect(find.text('Download course files', skipOffstage: false),
        findsOneWidget);
    expect(find.text('Six months', skipOffstage: false), findsWidgets);

    // The compare card's button must lead back to the priced plan list.
    await tester.tap(find.text('Choose Six months'));
    await tester.pumpAndSettle();
    expect(find.text('Choose a fixed-duration plan', skipOffstage: false),
        findsOneWidget);

    await tester.tap(find.text('Included'));
    await tester.pumpAndSettle();
    expect(find.text('Telegram delivery', skipOffstage: false), findsOneWidget);
    expect(find.text('2 course downloads a month', skipOffstage: false),
        findsOneWidget);

    await tester.tap(find.text('Plans'));
    await tester.pumpAndSettle();
    expect(find.text('Choose a fixed-duration plan', skipOffstage: false),
        findsOneWidget);
  });

  testWidgets('a locked course shows module previews and no download action',
      (tester) async {
    tester.view.physicalSize = const Size(1200, 5000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    await tester.runAsync(() async {
      await tester.pumpWidget(
          const MaterialApp(home: CourseDetailScreen(slug: 'locked-pack')));
      await Future<void>.delayed(const Duration(milliseconds: 900));
    });
    await tester.pump();

    expect(find.text('What\'s inside', skipOffstage: false), findsOneWidget);
    expect(find.text('Module A', skipOffstage: false), findsWidgets);
    expect(find.text('Download all', skipOffstage: false), findsNothing);
    expect(find.textContaining('t.me', skipOffstage: false), findsNothing);
    expect(find.textContaining('Buy this course', skipOffstage: false),
        findsOneWidget);
  });

  testWidgets('an exhausted allowance offers the rental and member price',
      (tester) async {
    tester.view.physicalSize = const Size(1200, 5000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    course = coursePayload('locked-pack',
        premium: true, canDownload: false, reason: 'quota');
    access = Map<String, dynamic>.from(course['access'] as Map);

    await tester.runAsync(() async {
      await tester.pumpWidget(
          const MaterialApp(home: CourseDetailScreen(slug: 'locked-pack')));
      await Future<void>.delayed(const Duration(milliseconds: 900));
    });
    await tester.pump();

    expect(
        find.textContaining('included downloads are used', skipOffstage: false),
        findsOneWidget);
    expect(find.textContaining('Rent until pass ends', skipOffstage: false),
        findsOneWidget);
    expect(find.textContaining('Keep it', skipOffstage: false), findsOneWidget);
  });

  testWidgets(
      'an owned course exposes the download action and no purchase panel',
      (tester) async {
    tester.view.physicalSize = const Size(1200, 5000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    course = coursePayload('locked-pack',
        premium: true, canDownload: true, reason: 'owned');
    access = Map<String, dynamic>.from(course['access'] as Map);

    await tester.runAsync(() async {
      await tester.pumpWidget(
          const MaterialApp(home: CourseDetailScreen(slug: 'locked-pack')));
      await Future<void>.delayed(const Duration(milliseconds: 900));
    });
    await tester.pump();

    expect(find.text('Download all', skipOffstage: false), findsOneWidget);
    expect(find.textContaining('Buy this course', skipOffstage: false),
        findsNothing);
    expect(find.textContaining('Rent until pass ends', skipOffstage: false),
        findsNothing);
  });

  testWidgets('an early-access free course says when it opens', (tester) async {
    tester.view.physicalSize = const Size(1200, 5000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    course = coursePayload(
      'locked-pack',
      premium: false,
      canDownload: false,
      reason: 'locked',
      earlyAccessUntil: '2030-01-10T09:00:00.000Z',
    );
    access = Map<String, dynamic>.from(course['access'] as Map);

    await tester.runAsync(() async {
      await tester.pumpWidget(
          const MaterialApp(home: CourseDetailScreen(slug: 'locked-pack')));
      await Future<void>.delayed(const Duration(milliseconds: 900));
    });
    await tester.pump();

    expect(
        find.text('Premium members get this course first', skipOffstage: false),
        findsOneWidget);
    expect(find.textContaining('opens to everyone on', skipOffstage: false),
        findsOneWidget);
  });
}
