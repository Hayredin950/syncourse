import 'package:flutter/material.dart';

/// The one navigator the app uses. Notification taps arrive from the platform
/// (including after a cold start), where there is no `BuildContext` yet; this
/// key lets them push a route once the shell is ready.
final appNavigatorKey = GlobalKey<NavigatorState>();
