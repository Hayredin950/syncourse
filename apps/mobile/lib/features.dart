import 'package:flutter/material.dart';

import 'api.dart';
import 'models.dart';
import 'theme.dart';

/// Server-authoritative feature gates, shared by every screen.
///
/// The API decides what this viewer may see; this controller only mirrors the
/// answer so the app can hide navigation and routes. Nothing here is a security
/// boundary — every gated endpoint re-checks on the server, so a hand-crafted
/// request for a hidden feature still gets a 404.
///
/// Mirrors `apps/web/src/lib/features.tsx` so the two clients cannot drift.
class FeaturesController extends ChangeNotifier {
  FeaturesController._();

  static final FeaturesController instance = FeaturesController._();

  /// Used only before the first successful `/features` call.
  ///
  /// Failing closed for the shipped public surfaces keeps a network blip from
  /// turning the app into a 404; unreleased keys are absent, so they stay
  /// closed. The server still enforces the real answer on every request.
  static const _fallbackStages = <String, String>{
    'ethiopian': 'admin',
    'books': 'admin',
    'circles': 'public',
    'assistant': 'public',
    'premium': 'public',
    'recommendations': 'public',
  };

  FeatureCatalog? _catalog;
  bool _loading = true;
  bool _ready = false;
  int _inflight = 0;

  bool get loading => _loading;

  /// True after at least one successful catalogue load.
  bool get ready => _ready;

  bool get isStaff => _catalog?.isStaff ?? false;

  List<FeatureRecord> get features => _catalog?.features ?? const [];

  FeatureRelease? get release => _catalog?.release;

  String? stageOf(String key) {
    for (final f in features) {
      if (f.key == key) return f.stage;
    }
    return null;
  }

  bool canSee(String key) {
    final stage = stageOf(key) ?? _fallbackStages[key] ?? 'off';
    switch (stage) {
      case 'public':
        return true;
      case 'admin':
        return isStaff;
      default:
        return false;
    }
  }

  /// Reload the catalogue for the current identity. Safe to call often: the
  /// last request wins, and a failure keeps the previous answer instead of
  /// flashing every hidden shelf open or closed.
  Future<void> refresh() async {
    final id = ++_inflight;
    if (!_ready) {
      _loading = true;
      notifyListeners();
    }
    try {
      final next = await Api.features();
      if (id != _inflight) return;
      _catalog = next;
      _ready = true;
    } catch (_) {
      // Keep whatever we had. An older API without `/features` lands here too;
      // the fallback stages below still keep unfinished shelves closed.
    } finally {
      if (id == _inflight) {
        _loading = false;
        // The first answer — success or failure — is enough to stop gating on
        // a spinner. Fallbacks are deliberately fail-closed, so a network blip
        // can never reveal an unreleased shelf.
        _ready = true;
        notifyListeners();
      }
    }
  }

  /// Dismiss the one-time release notice. Clears immediately so the dialog
  /// closes on tap; restores it if the "seen" write fails, so it can be shown
  /// again rather than silently lost.
  Future<void> dismissRelease() async {
    final current = _catalog?.release;
    if (current == null) return;
    _catalog = _catalog!.withRelease(null);
    notifyListeners();
    try {
      await Api.markFeatureReleaseSeen(current.id);
    } catch (_) {
      _catalog = _catalog!.withRelease(current);
      notifyListeners();
    }
  }
}

/// Makes the controller available to the tree and rebuilds dependants when the
/// catalogue changes, so a gate flips without restarting the app.
class FeatureScope extends InheritedNotifier<FeaturesController> {
  const FeatureScope({
    super.key,
    required FeaturesController controller,
    required super.child,
  }) : super(notifier: controller);

  static FeaturesController watch(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<FeatureScope>();
    return scope?.notifier ?? FeaturesController.instance;
  }

  static FeaturesController read(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<FeatureScope>();
    return scope?.notifier ?? FeaturesController.instance;
  }
}

/// Route-level gate for a feature surface.
///
/// Waiting for the first answer beats flashing "not available" at staff queued
/// for preview, or a shelf for a reader about to be told it is not released.
class FeatureGate extends StatelessWidget {
  const FeatureGate({
    super.key,
    required this.feature,
    required this.child,
  });

  final String feature;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final features = FeatureScope.watch(context);
    if (!features.ready) {
      return const Scaffold(
        body: Center(child: CircularProgressIndicator()),
      );
    }
    if (features.canSee(feature)) return child;
    return _LockedScreen(feature: feature);
  }
}

/// The one-time "this just went live" notice.
///
/// Shown once per release per reader, from the server's unseen-release answer.
/// Dismissing marks it seen; "Take a look" does both and opens the feature.
Future<void> showFeatureReleaseDialog(
    BuildContext context, FeatureRelease release) async {
  final visit = await showDialog<bool>(
    context: context,
    barrierDismissible: true,
    builder: (ctx) => AlertDialog(
      backgroundColor: AppColors.surfaceRaised,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
      title: Row(
        children: [
          const Icon(Icons.auto_awesome, size: 18, color: AppColors.accent),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              release.title,
              style: const TextStyle(
                fontSize: 16,
                fontWeight: FontWeight.w800,
                color: AppColors.text,
              ),
            ),
          ),
        ],
      ),
      content: Text(
        release.body,
        style:
            const TextStyle(fontSize: 13, height: 1.55, color: AppColors.dim),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(ctx, false),
          child: const Text('Later', style: TextStyle(color: AppColors.ink4)),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(ctx, true),
          style: FilledButton.styleFrom(
            backgroundColor: AppColors.accent,
            foregroundColor: const Color(0xFF161310),
          ),
          child: Text(release.deepLink == null ? 'Got it' : 'Take a look'),
        ),
      ],
    ),
  );
  await FeaturesController.instance.dismissRelease();
  if (visit == true &&
      release.deepLink != null &&
      release.deepLink!.isNotEmpty &&
      context.mounted) {
    openFeatureDeepLink(context, release.deepLink!);
  }
}

/// Open a server-configured release link inside the app when the shell knows
/// the route, and fall back to Browse rather than crashing on an unknown path.
void openFeatureDeepLink(BuildContext context, String link) {
  if (!link.startsWith('/')) return;
  if (link == '/assistant') {
    Navigator.pushNamed(context, '/ask');
    return;
  }
  const simple = <String>{
    '/ethiopian',
    '/books',
    '/updates',
    '/download',
    '/premium',
    '/circles',
    '/recommendations',
    '/paths',
    '/lecturers',
    '/organizations',
    '/support',
    '/notifications',
    '/my-learning',
    '/offline',
    '/certificates',
    '/lists',
    '/browse',
  };
  if (simple.contains(link)) {
    Navigator.pushNamed(context, link);
    return;
  }
  const prefixes = <String>[
    '/resources/',
    '/courses/',
    '/lecturers/',
    '/organizations/',
    '/publishers/',
    '/paths/',
    '/lists/',
    '/u/',
    '/legal/',
  ];
  for (final prefix in prefixes) {
    if (link.startsWith(prefix)) {
      Navigator.pushNamed(context, link);
      return;
    }
  }
  Navigator.pushNamed(context, '/browse');
}

class _LockedScreen extends StatelessWidget {
  const _LockedScreen({required this.feature});

  final String feature;

  @override
  Widget build(BuildContext context) {
    final isBooks = feature == 'books';
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Align(
              alignment: Alignment.centerLeft,
              child: IconButton(
                tooltip: 'Back',
                onPressed: () => Navigator.maybePop(context),
                icon: const Icon(Icons.arrow_back),
              ),
            ),
            Expanded(
              child: Center(
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 32),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 64,
                        height: 64,
                        decoration: BoxDecoration(
                          color: AppColors.accentSoft,
                          borderRadius: BorderRadius.circular(20),
                        ),
                        child: const Icon(Icons.lock_outline,
                            size: 28, color: AppColors.accent),
                      ),
                      const SizedBox(height: 18),
                      Text(
                        isBooks
                            ? 'Books is not available yet'
                            : 'This shelf is not available yet',
                        textAlign: TextAlign.center,
                        style: const TextStyle(
                          fontSize: 20,
                          fontWeight: FontWeight.w800,
                          color: AppColors.text,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        'We are still preparing it. Check back soon.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 13,
                          height: 1.5,
                          color: AppColors.dim,
                        ),
                      ),
                      const SizedBox(height: 20),
                      FilledButton(
                        onPressed: () => Navigator.maybePop(context),
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.accent,
                          foregroundColor: const Color(0xFF161310),
                        ),
                        child: const Text('Back'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
