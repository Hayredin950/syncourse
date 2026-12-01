import 'dart:async';
import 'dart:io';

import 'package:app_links/app_links.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'app_navigation.dart';
import 'features.dart';
import 'notifications.dart';
import 'models.dart';
import 'screens/assistant_screen.dart';
import 'screens/auth_screen.dart';
import 'screens/browse_screen.dart';
import 'screens/certificates_screen.dart';
import 'screens/circles_screen.dart';
import 'screens/course_detail_screen.dart';
import 'screens/download_screen.dart';
import 'screens/entity_screens.dart';
import 'screens/features_screen.dart';
import 'screens/home_screen.dart';
import 'screens/lesson_screen.dart';
import 'screens/legal_screen.dart';
import 'screens/list_detail_screen.dart';
import 'screens/lists_screen.dart';
import 'screens/my_learning_screen.dart';
import 'screens/notifications_screen.dart';
import 'screens/support_screen.dart';
import 'screens/offline_screen.dart';
import 'screens/onboarding_screen.dart';
import 'screens/path_screens.dart';
import 'screens/premium_screen.dart';
import 'screens/profile_screen.dart';
import 'screens/public_profile_screen.dart';
import 'screens/recommendations_screen.dart';
import 'screens/resource_screens.dart';
import 'screens/search_screen.dart';
import 'screens/shelf_screens.dart';
import 'screens/updates_screen.dart';
import 'theme.dart';
import 'updater.dart';
import 'widgets/desktop_shell.dart';
import 'widgets/update_notice.dart';

void main() {
  runApp(const SynCourseApp());
}

class SynCourseApp extends StatefulWidget {
  const SynCourseApp({super.key});

  @override
  State<SynCourseApp> createState() => _SynCourseAppState();
}

class _SynCourseAppState extends State<SynCourseApp> {
  // Shared with `PushNotifications`: a tap on an OS notification has no
  // BuildContext, so it pushes through this same key.
  final _navigator = appNavigatorKey;
  final _messenger = GlobalKey<ScaffoldMessengerState>();
  final _shell = GlobalKey<ShellState>();
  StreamSubscription<Uri>? _links;
  int _tab = 0;
  UserProfile? _user;
  bool _onboardingShown = false;
  bool _legalChecked = false;
  bool _shellReady = false;
  bool _updatePrompted = false;
  bool _featurePrompted = false;

  @override
  void initState() {
    super.initState();
    // Load the server's feature answer immediately: the shell needs it to hide
    // unfinished shelves even before a reader signs in.
    unawaited(FeaturesController.instance.refresh());
    // Google's callback can only redirect to the API, which then bounces to
    // `syncourse://auth?token=…`. Catch that link, store the session and return
    // to the shell. Only Android and iOS have a registered handler today.
    if (Platform.isAndroid || Platform.isIOS) _listenForLinks();
    // The update check runs in the background from the first frame. Its result
    // surfaces as a launch dialog once, then as the Home banner and the row in
    // Me → Settings until the reader actually installs it.
    AppUpdater.instance.addListener(_onUpdateChanged);
    unawaited(AppUpdater.instance.init());
    // Bell badge + local notifications. Safe before sign-in: the controller
    // clears the badge when there is no token and still watches public drops.
    unawaited(NotificationsController.instance.start());
    _loadMe();
  }

  /// The desktop top bar mirrors the web's signed-in state: Premium accounts
  /// see a badge, everyone else the upgrade pill, and signed-out users a
  /// Sign-in pill. A failed call means signed out, not an error worth showing.
  Future<void> _loadMe() async {
    try {
      final me = await Api.me();
      if (!mounted) return;
      setState(() => _user = me);
      // The identity is known now, so staff previews and the reader's unseen
      // release are part of the answer.
      await FeaturesController.instance.refresh();
      unawaited(NotificationsController.instance.refresh());
      if (!mounted) return;
      // A brand-new account sees the welcome flow once. It is pushed after the
      // first frame so the navigator and the shell both exist.
      if (me.onboardedAt == null && !_onboardingShown) {
        _onboardingShown = true;
        WidgetsBinding.instance.addPostFrameCallback((_) async {
          await _navigator.currentState?.pushNamed('/onboarding');
          if (mounted) _loadMe();
        });
      } else {
        _shellReady = true;
        // The update prompt is the one that matters when both are due: show it
        // first, then the legal nudge, then any feature release.
        _maybePromptUpdate()
            .whenComplete(_maybePromptLegal)
            .whenComplete(_maybePromptFeatureRelease);
      }
    } catch (_) {
      if (mounted) setState(() => _user = null);
      // Signed out still gets the public catalogue.
      await FeaturesController.instance.refresh();
      // Signed out is still a shell worth updating.
      _shellReady = true;
      _maybePromptUpdate().whenComplete(_maybePromptFeatureRelease);
    }
  }

  /// Modern-app behaviour: if a newer build exists, ask once per launch. The
  /// dialog is optional — "Later" closes it for this run only, and it comes
  /// back the next time the app opens until the update is taken.
  void _onUpdateChanged() {
    if (AppUpdater.instance.hasUpdate) _maybePromptUpdate();
  }

  Future<void> _maybePromptUpdate() async {
    if (_updatePrompted || !_shellReady) return;
    if (!AppUpdater.instance.hasUpdate) return;
    final navContext = _navigator.currentContext;
    if (navContext == null) return;
    _updatePrompted = true;
    await showUpdateDialog(navContext);
  }

  /// One-time release notice per launch, like the web's dialog. The server
  /// returns only releases this reader has not seen, so dismissing it is a
  /// one-line write and a failure simply shows it again next launch.
  Future<void> _maybePromptFeatureRelease() async {
    if (_featurePrompted) return;
    final release = FeaturesController.instance.release;
    if (release == null) return;
    final navContext = _navigator.currentContext;
    if (navContext == null) return;
    _featurePrompted = true;
    await showFeatureReleaseDialog(navContext, release);
  }

  /// The web's `LegalConsent`, once per app run. A failure is silent: the
  /// prompt is a nudge, never a gate.
  Future<void> _maybePromptLegal() async {
    if (_legalChecked) return;
    _legalChecked = true;
    try {
      final status = await Api.legalStatus();
      final pending = ((status['pending'] as List?) ?? const [])
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      if (pending.isEmpty || !mounted) return;
      final navContext = _navigator.currentContext;
      if (navContext == null) return;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) showLegalConsentSheet(navContext, pending);
      });
    } catch (_) {
      /* Silent by design. */
    }
  }

  void _goTab(int index) {
    _navigator.currentState?.popUntil((route) => route.isFirst);
    _shell.currentState?.select(index);
    if (mounted) setState(() => _tab = index);
    if (index == 5) _loadMe();
  }

  Future<void> _push(String route, [Object? arguments]) async {
    await _navigator.currentState?.pushNamed(route, arguments: arguments);
  }

  Future<void> _openWeb(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  Future<void> _listenForLinks() async {
    final links = AppLinks();
    // Attach the stream before asking for the launch link. A Google sign-in
    // that brings a backgrounded app forward can deliver its deep link while
    // getInitialLink() is still in flight; with the listener added afterwards
    // that first link was dropped and the reader had to tap "Continue with
    // Google" a second time.
    _links = links.uriLinkStream.listen(
      _handleLink,
      onError: (_) {},
    );
    try {
      final initial = await links.getInitialLink();
      if (initial != null) await _handleLink(initial);
    } catch (_) {
      // A cold start without a link is the normal case.
    }
  }

  bool _handlingLink = false;

  Future<void> _handleLink(Uri uri) async {
    if (uri.scheme != 'syncourse' || uri.host != 'auth') return;
    final token = uri.queryParameters['token'];
    if (token == null || token.isEmpty) return;
    // The launch link may also be emitted by the stream. Handling it twice
    // signs in twice and pops the shell mid-render, so take one at a time.
    if (_handlingLink) return;
    _handlingLink = true;
    try {
      await Api.setToken(token);
      if (!mounted) return;
      _navigator.currentState?.pushNamedAndRemoveUntil('/', (route) => false);
      await _loadMe();
      _messenger.currentState?.showSnackBar(
        const SnackBar(content: Text('Signed in')),
      );
    } finally {
      _handlingLink = false;
    }
  }

  @override
  void dispose() {
    AppUpdater.instance.removeListener(_onUpdateChanged);
    _links?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return FeatureScope(
      controller: FeaturesController.instance,
      child: MaterialApp(
        title: 'Syncourse',
        navigatorKey: _navigator,
        scaffoldMessengerKey: _messenger,
        debugShowCheckedModeBanner: false,
        theme: AppTheme.dark,
        initialRoute: '/',
        builder: (context, child) {
          if (MediaQuery.sizeOf(context).width < kDesktopBreakpoint ||
              child == null) {
            return child ?? const SizedBox.shrink();
          }
          // The web keeps its TopNav and footer around every route, so the
          // desktop frame sits outside the Navigator rather than inside the home
          // tab. Pushed pages therefore keep the same chrome.
          // `Material` is not just a surface here: it also installs the
          // DefaultTextStyle the chrome relies on. Without it, every Text in the
          // top bar and footer falls back to Flutter's error style (yellow
          // underline), and hovering an InkWell throws in Material.of because
          // there is no ancestor to paint the ripple on.
          return Material(
            color: AppColors.bg,
            // The web's `.site-shell`: one warm light source above the page so
            // the near-black never reads as a flat void.
            child: DecoratedBox(
              decoration: const BoxDecoration(gradient: AppGradients.shell),
              child: Column(
                children: [
                  DesktopTopBar(
                    tab: _tab,
                    user: _user,
                    onTab: _goTab,
                    onCircles: () => _push('/circles'),
                    onPremium: () => _push('/premium'),
                    onSignIn: () {
                      _push('/auth').then((_) => _loadMe());
                    },
                    onDownload: () => _push('/download'),
                    onSearch: (q) => _push('/search', {'q': q}),
                    onBrowseType: (type) => _push('/browse', {'type': type}),
                    onResources: () => _push('/resources'),
                    onEthiopian: () => _push('/ethiopian'),
                    onBooks: () => _push('/books'),
                    onNotifications: () => _push('/notifications'),
                    onAdmin: () =>
                        _openWeb('https://syncourse.pages.dev/admin'),
                  ),
                  Expanded(
                    child: Center(
                      child: ConstrainedBox(
                        constraints:
                            const BoxConstraints(maxWidth: kPageMaxWidth),
                        child: child,
                      ),
                    ),
                  ),
                  DesktopFooter(
                    onDownload: () => _push('/download'),
                    onOpenWeb: () => _openWeb('https://syncourse.pages.dev'),
                    onLegal: (slug) => _push('/legal/$slug'),
                  ),
                ],
              ),
            ),
          );
        },
        routes: {
          '/': (_) => Shell(
                key: _shell,
                onTabChanged: (index) {
                  if (mounted) setState(() => _tab = index);
                  if (index == 5) _loadMe();
                },
              ),
          '/auth': (_) => const AuthScreen(),
          '/browse': (_) => const BrowseScreen(),
          '/ask': (_) => const AssistantScreen(),
          '/search': (_) => const SearchScreen(),
          '/my-learning': (_) => const MyLearningScreen(),
          '/offline': (_) => const OfflineScreen(),
          '/certificates': (_) => const CertificatesScreen(),
          '/lists': (_) => const ListsScreen(),
          '/me': (_) => const ProfileScreen(),
          '/premium': (_) => const PremiumScreen(),
          '/circles': (_) => const CirclesScreen(),
          '/paths': (_) => const PathsScreen(),
          '/recommendations': (_) => const RecommendationsScreen(),
          '/books': (_) =>
              const FeatureGate(feature: 'books', child: BooksScreen()),
          '/ethiopian': (_) =>
              const FeatureGate(feature: 'ethiopian', child: EthiopianScreen()),
          '/features-admin': (_) => const FeaturesScreen(),
          '/updates': (_) => const UpdatesScreen(),
          '/lecturers': (_) => const LecturersScreen(),
          '/organizations': (_) => const OrganizationsScreen(),
          '/download': (_) => const DownloadScreen(),
          '/notifications': (_) => const NotificationsScreen(),
          '/support': (_) => const SupportScreen(),
          '/onboarding': (_) => const OnboardingScreen(),
        },
        onGenerateRoute: (settings) {
          final name = settings.name ?? '';
          if (name.startsWith('/courses/')) {
            final parts = name.split('/');
            if (parts.length == 3) {
              return MaterialPageRoute(
                builder: (_) => CourseDetailScreen(slug: parts[2]),
                settings: settings,
              );
            }
            if (parts.length == 5 && parts[3] == 'lessons') {
              return MaterialPageRoute(
                builder: (_) => LessonScreen(lessonId: parts[4]),
                settings: settings,
              );
            }
          }
          if (name.startsWith('/lists/')) {
            return MaterialPageRoute(
              builder: (_) =>
                  ListDetailScreen(listId: name.substring('/lists/'.length)),
              settings: settings,
            );
          }
          if (name == '/resources') {
            final args = settings.arguments;
            final map = args is Map ? args : const {};
            return MaterialPageRoute(
              builder: (_) => ResourcesScreen(
                initialType: map['type'] as String?,
                initialCategory: map['category'] as String?,
                initialCategoryName: map['categoryName'] as String?,
                initialTag: map['tag'] as String?,
              ),
              settings: settings,
            );
          }
          if (name.startsWith('/resources/')) {
            return MaterialPageRoute(
              builder: (_) => ResourceDetailScreen(
                  slug: name.substring('/resources/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/paths/')) {
            return MaterialPageRoute(
              builder: (_) =>
                  PathDetailScreen(id: name.substring('/paths/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/lecturers/')) {
            return MaterialPageRoute(
              builder: (_) => LecturerDetailScreen(
                  slug: name.substring('/lecturers/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/publishers/')) {
            return MaterialPageRoute(
              builder: (_) => OrganizationDetailScreen(
                  slug: name.substring('/publishers/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/organizations/')) {
            return MaterialPageRoute(
              builder: (_) => OrganizationDetailScreen(
                  slug: name.substring('/organizations/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/u/')) {
            return MaterialPageRoute(
              builder: (_) =>
                  PublicProfileScreen(username: name.substring('/u/'.length)),
              settings: settings,
            );
          }
          if (name.startsWith('/legal/')) {
            return MaterialPageRoute(
              builder: (_) =>
                  LegalScreen(type: name.substring('/legal/'.length)),
              settings: settings,
            );
          }
          return null;
        },
      ),
    );
  }
}

/// Six tabs, matching the web's `BottomNav`: Home, Browse, Ask, Search,
/// Collections, Me. The bar floats over the page with a blurred glass fill.
class Shell extends StatefulWidget {
  const Shell({super.key, this.onTabChanged});

  final ValueChanged<int>? onTabChanged;

  @override
  State<Shell> createState() => ShellState();
}

class ShellState extends State<Shell> {
  int _index = 0;

  int get index => _index;

  /// Used by the desktop top bar to switch tabs after popping any pushed page.
  void select(int index) {
    if (index == _index) return;
    setState(() => _index = index);
    widget.onTabChanged?.call(index);
  }

  static const _pages = [
    HomeScreen(),
    BrowseScreen(),
    AssistantScreen(),
    SearchScreen(),
    ListsScreen(),
    ProfileScreen(),
  ];

  static const _tabs = [
    (icon: Icons.home_outlined, active: Icons.home, label: 'Home'),
    (icon: Icons.grid_view_outlined, active: Icons.grid_view, label: 'Browse'),
    (
      icon: Icons.auto_awesome_outlined,
      active: Icons.auto_awesome,
      label: 'Ask'
    ),
    (icon: Icons.search, active: Icons.search, label: 'Search'),
    (icon: Icons.bookmark_border, active: Icons.bookmark, label: 'Collections'),
    (
      icon: Icons.account_circle_outlined,
      active: Icons.account_circle,
      label: 'Me'
    ),
  ];

  void _select(int index) => select(index);

  @override
  Widget build(BuildContext context) {
    // At the web's 760px breakpoint the floating tab bar and mobile header give
    // way to the desktop frame in `MaterialApp.builder`.
    if (MediaQuery.sizeOf(context).width >= kDesktopBreakpoint) {
      return Scaffold(
        // Transparent so the shell's radial glow (`.site-shell`) shows through
        // instead of being covered by a flat near-black slab.
        backgroundColor: Colors.transparent,
        body: IndexedStack(index: _index, children: _pages),
      );
    }
    return Scaffold(
      extendBody: true,
      body: IndexedStack(index: _index, children: _pages),
      bottomNavigationBar: SafeArea(
        top: false,
        child: Container(
          margin: const EdgeInsets.fromLTRB(14, 0, 14, 10),
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
          decoration: BoxDecoration(
            color: const Color(0xE8171512),
            borderRadius: BorderRadius.circular(22),
            border: Border.all(color: AppColors.hairline),
            boxShadow: const [
              BoxShadow(
                color: Color(0x99000000),
                blurRadius: 22,
                offset: Offset(0, 10),
              ),
            ],
          ),
          child: Row(
            children: [
              for (var i = 0; i < _tabs.length; i++)
                Expanded(
                  child: _NavTab(
                    icon: _index == i ? _tabs[i].active : _tabs[i].icon,
                    label: _tabs[i].label,
                    active: _index == i,
                    onTap: () => _select(i),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _NavTab extends StatelessWidget {
  const _NavTab({
    required this.icon,
    required this.label,
    required this.active,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final bool active;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(16),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 160),
        padding: const EdgeInsets.symmetric(vertical: 5),
        decoration: BoxDecoration(
          color: active ? AppColors.accentSoft : Colors.transparent,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon,
                size: 20, color: active ? AppColors.accent : AppColors.ink5),
            const SizedBox(height: 3),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 8.5,
                fontWeight: FontWeight.w700,
                color: active ? AppColors.accent : AppColors.ink5,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
