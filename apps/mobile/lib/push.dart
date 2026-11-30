import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'app_navigation.dart';

/// OS notifications for new content and app updates.
///
/// Android 13+ and iOS ask the reader once; the answer is remembered by the
/// system. Everything is local: the app checks the API while it is running (and
/// when it returns to the foreground), so there is no push service key to run.
class PushNotifications {
  PushNotifications._();
  static final PushNotifications instance = PushNotifications._();

  final _plugin = FlutterLocalNotificationsPlugin();
  bool _ready = false;
  bool _permissionAsked = false;

  static const _channelId = 'syncourse_updates';
  static const _channelName = 'Syncourse updates';

  Future<void> init() async {
    if (_ready) return;
    try {
      const settings = InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(),
        macOS: DarwinInitializationSettings(),
        linux: LinuxInitializationSettings(defaultActionName: 'Open'),
      );
      await _plugin.initialize(
        settings,
        onDidReceiveNotificationResponse: _onResponse,
      );
      final android = _plugin.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>();
      await android?.createNotificationChannel(const AndroidNotificationChannel(
        _channelId,
        _channelName,
        description: 'New courses, replies and app updates',
        importance: Importance.high,
      ));
      _ready = true;
    } catch (e) {
      // A desktop build without a notification daemon is not an error worth
      // interrupting the reader over; the in-app badge still works.
      debugPrint('notifications unavailable: $e');
      _ready = false;
    }
  }

  /// Ask once, on the first run after install/update.
  Future<void> requestPermission() async {
    if (_permissionAsked) return;
    _permissionAsked = true;
    await init();
    if (!_ready) return;
    try {
      if (Platform.isAndroid) {
        await _plugin
            .resolvePlatformSpecificImplementation<
                AndroidFlutterLocalNotificationsPlugin>()
            ?.requestNotificationsPermission();
      } else if (Platform.isIOS) {
        await _plugin
            .resolvePlatformSpecificImplementation<
                IOSFlutterLocalNotificationsPlugin>()
            ?.requestPermissions(alert: true, badge: true, sound: true);
      } else if (Platform.isMacOS) {
        await _plugin
            .resolvePlatformSpecificImplementation<
                MacOSFlutterLocalNotificationsPlugin>()
            ?.requestPermissions(alert: true, badge: true, sound: true);
      }
    } catch (_) {
      /* The system may refuse; in-app notifications still work. */
    }
  }

  Future<void> show({
    required String title,
    required String body,
    String? payload,
  }) async {
    await init();
    if (!_ready) return;
    const details = NotificationDetails(
      android: AndroidNotificationDetails(
        _channelId,
        _channelName,
        channelDescription: 'New courses, replies and app updates',
        importance: Importance.high,
        priority: Priority.high,
        icon: '@mipmap/ic_launcher',
      ),
      iOS: DarwinNotificationDetails(
        presentAlert: true,
        presentBadge: true,
        presentSound: true,
      ),
      macOS: DarwinNotificationDetails(
        presentAlert: true,
        presentBadge: true,
        presentSound: true,
      ),
      linux: LinuxNotificationDetails(),
    );
    try {
      await _plugin.show(
        DateTime.now().millisecondsSinceEpoch.remainder(1 << 31),
        title,
        body,
        details,
        payload: payload,
      );
    } catch (e) {
      debugPrint('could not show notification: $e');
    }
  }

  /// Handles a tap on a notification while the app is alive.
  void _onResponse(NotificationResponse response) {
    _open(response.payload);
  }

  /// Handles the tap that launched a terminated app.
  Future<void> openLaunchTarget() async {
    try {
      final details = await _plugin.getNotificationAppLaunchDetails();
      if (details?.didNotificationLaunchApp == true) {
        final payload = details?.notificationResponse?.payload;
        // The first frame may still be building when a cold start is handled.
        WidgetsBinding.instance.addPostFrameCallback((_) => _open(payload));
      }
    } catch (_) {}
  }

  void _open(String? payload) {
    final nav = appNavigatorKey.currentState;
    if (nav == null) return;
    if (payload == null || !payload.startsWith('/')) {
      nav.pushNamed('/notifications');
      return;
    }
    // A deep link can carry a query (`/support?ticket=<id>`); the route itself
    // is the part before the `?`, and the screen takes the rest as an argument.
    final parts = payload.split('?');
    final args =
        parts.length > 1 ? Uri.splitQueryString(parts[1])['ticket'] : null;
    nav.pushNamed(parts.first, arguments: args);
  }
}
