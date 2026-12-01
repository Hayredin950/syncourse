import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../features.dart';
import '../models.dart';
import '../recent_courses.dart';
import '../theme.dart';
import '../widgets/ui.dart';
import '../widgets/update_notice.dart';

const _telegramPromptKey = 'syncourse:telegramPromptDismissedAt';
const _telegramRemindAfter = Duration(days: 3);

/// The phone home screen, rebuilt from `apps/web/src/app/page.tsx`: the
/// category strip, the featured hero carousel, and the same rails in the same
/// order — new drops, trending, top ten, editors, categories, instructors,
/// publishers, resources, community shelves and paths.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late Future<HomeFeed> _feed;
  Future<ResourceList>? _resources;
  Future<List<CourseCollection>>? _collections;
  Future<Map<String, dynamic>?>? _forYou;
  Future<Map<String, dynamic>?>? _forYear;
  Map<String, int>? _libraryCounts;
  bool _signedIn = false;
  String _trendTab = 'popular';
  bool _telegramPromptChecked = false;

  @override
  void initState() {
    super.initState();
    RecentCourses.init();
    _load();
  }

  void _load() {
    _feed = Api.home().then((feed) {
      // The "Jump back in" shelf is stored on the device; refresh its New flags
      // from this feed so the ribbon is never stale or missing.
      unawaited(RecentCourses.reconcile([
        ...feed.latest,
        ...feed.trending,
        ...feed.topRated,
        for (final rail in feed.rails) ...rail.courses,
      ]));
      return feed;
    });
    _resources = Api.resources(limit: 9, sort: 'newest');
    _collections =
        Api.browseLists(limit: 8).catchError((_) => <CourseCollection>[]);
    _signedIn = false;
    _forYou = Api.loadToken().then((token) async {
      if (token == null) return null;
      _signedIn = true;
      unawaited(_maybePromptTelegram());
      try {
        return await Api.forYou(limit: 12);
      } catch (_) {
        return null;
      }
    });
    // "For your year" only exists once a reader has set a study profile; the
    // endpoint otherwise answers with popularity the rails already show.
    _forYear = Api.loadToken().then((token) async {
      if (token == null) return null;
      try {
        return await Api.forYear(limit: 10);
      } catch (_) {
        return null;
      }
    });
    _libraryCounts = null;
    Api.loadToken().then((token) async {
      if (token == null) return;
      try {
        final lib = await Api.myLearning();
        if (!mounted) return;
        setState(() => _libraryCounts = {
              'downloaded': lib.downloaded.length,
              'saved': lib.saved.length,
            });
      } catch (_) {
        // The nudge still renders; the bars simply stay empty.
      }
    });
  }

  /// First-login Telegram nudge, mirroring the web prompt.
  ///
  /// Bot downloads need the numeric id, so a reader who never connects only
  /// finds out when a file refuses to send. Ask once, remember "Not now" for a
  /// few days, and never stack two dialogs if the home screen reloads.
  Future<void> _maybePromptTelegram() async {
    if (_telegramPromptChecked || !mounted) return;
    _telegramPromptChecked = true;
    Map<String, dynamic> status;
    try {
      status = await Api.telegramLink();
    } catch (_) {
      // Offline or signed out: try again on the next visit.
      _telegramPromptChecked = false;
      return;
    }
    if (status['linked'] == true) return;

    final prefs = await SharedPreferences.getInstance();
    final last = prefs.getInt(_telegramPromptKey) ?? 0;
    final now = DateTime.now().millisecondsSinceEpoch;
    if (last > 0 && now - last < _telegramRemindAfter.inMilliseconds) return;
    if (!mounted) return;

    final connect = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Connect Telegram'),
        content: const Text(
          'Link this account once to download courses in the bot. '
          'Free and Premium files both arrive there, so there is nothing to '
          'set up again on another device.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Connect'),
          ),
        ],
      ),
    );
    if (connect != true) {
      await prefs.setInt(_telegramPromptKey, now);
      return;
    }
    try {
      final minted = await Api.telegramLinkToken();
      final link = minted['link'] as String?;
      final uri = link == null ? null : Uri.tryParse(link);
      if (uri != null) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
              content: Text('Could not create a connect link — try again')),
        );
      }
    }
  }

  Future<void> _reload() async {
    setState(_load);
    await _feed;
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: FutureBuilder<HomeFeed>(
          future: _feed,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return Column(
                children: [
                  SyncourseHeader(showBack: Navigator.canPop(context)),
                  const Expanded(
                    child: Center(child: CircularProgressIndicator()),
                  ),
                ],
              );
            }
            if (snapshot.hasError) {
              return Column(
                children: [
                  SyncourseHeader(showBack: Navigator.canPop(context)),
                  Expanded(
                    child: LoadError(
                      message: '${snapshot.error}',
                      onRetry: () => setState(_load),
                    ),
                  ),
                ],
              );
            }
            final feed = snapshot.data!;
            final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
            return RefreshIndicator(
              onRefresh: _reload,
              color: AppColors.accent,
              backgroundColor: AppColors.surface,
              child: ListView(
                padding: EdgeInsets.only(
                  bottom: wide ? 48 : 126,
                  left: wide ? 24 : 0,
                  right: wide ? 24 : 0,
                ),
                children: [
                  SyncourseHeader(showBack: Navigator.canPop(context)),
                  const UpdateNotice(),
                  // The desktop top bar already carries the category row; the
                  // phone strip would be the same five chips twice.
                  if (!wide) _CategoryStrip(),
                  const _PromoBanner(),
                  if (feed.trending.isNotEmpty) ...[
                    SizedBox(height: wide ? 8 : 4),
                    _Hero(feed: feed),
                  ],
                  FutureBuilder<Map<String, dynamic>?>(
                    future: _forYou,
                    builder: (context, snap) {
                      final data = snap.data;
                      if (data == null) return const SizedBox.shrink();
                      final courses = ((data['courses'] as List?) ?? [])
                          .map((e) => CourseSummary.fromJson(
                              Map<String, dynamic>.from(e as Map)))
                          .toList();
                      if (courses.isEmpty) return const SizedBox.shrink();
                      final source = data['source'] as String? ?? 'popular';
                      return _Rail(
                        title: 'For you',
                        subtitle: source == 'personalised'
                            ? 'Picked from what you have saved, downloaded and rated.'
                            : 'Popular right now — save or rate a course and this grows sharper.',
                        courses: courses,
                        onSeeAll: () =>
                            Navigator.pushNamed(context, '/recommendations'),
                      );
                    },
                  ),
                  // Jump back in — the last courses this device opened.
                  ValueListenableBuilder<List<CourseSummary>>(
                    valueListenable: RecentCourses.notifier,
                    builder: (context, recent, _) {
                      if (recent.isEmpty) return const SizedBox.shrink();
                      return _Rail(
                        title: 'Jump back in',
                        subtitle:
                            'The courses you opened recently — pick up where you left off.',
                        courses: recent,
                        trailing: TextButton(
                          onPressed: RecentCourses.clear,
                          style: TextButton.styleFrom(
                            foregroundColor: AppColors.dim,
                            textStyle: const TextStyle(
                                fontSize: 12, fontWeight: FontWeight.w600),
                          ),
                          child: const Text('Clear'),
                        ),
                      );
                    },
                  ),
                  _Rail(
                    title: 'New drops',
                    subtitle: 'New courses and fresh lessons, newest first.',
                    courses: feed.latest,
                    onSeeAll: () =>
                        Navigator.pushNamed(context, '/browse', arguments: {
                      'sort': 'newest',
                    }),
                  ),
                  _Rail(
                    title: 'The courses everyone\'s watching this week',
                    subtitle: 'Ranked by what people actually take.',
                    courses: _trendSource(feed),
                    onSeeAll: () => Navigator.pushNamed(context, '/browse',
                        arguments: {'sort': 'top-rated'}),
                    trailing: _TrendTabs(
                      value: _trendTab,
                      onChanged: (v) => setState(() => _trendTab = v),
                    ),
                  ),
                  _Rail(
                    title: 'Top 10 on Syncourse today',
                    subtitle: 'What everyone is learning right now.',
                    courses: feed.topRated.take(10).toList(),
                    onSeeAll: () => Navigator.pushNamed(context, '/browse',
                        arguments: {'sort': 'top-rated'}),
                  ),
                  if (feed.topRated.length > 3)
                    _WideRail(
                      title: 'Our editors\' most acclaimed',
                      subtitle: 'Hand-picked, highest rated first.',
                      courses: feed.topRated.take(8).toList(),
                      onSeeAll: () => Navigator.pushNamed(context, '/browse',
                          arguments: {'sort': 'top-rated'}),
                    ),
                  if (feed.categories.isNotEmpty)
                    _CategoryRow(categories: feed.categories),
                  if (feed.lecturers.isNotEmpty)
                    _InstructorRow(lecturers: feed.lecturers),
                  if (feed.bestOf.isNotEmpty) _BestOfRow(bestOf: feed.bestOf),
                  FutureBuilder<ResourceList>(
                    future: _resources,
                    builder: (context, snap) {
                      final data = snap.data;
                      if (data == null || data.results.isEmpty) {
                        return const SizedBox.shrink();
                      }
                      return _ResourcesBand(data: data);
                    },
                  ),
                  FutureBuilder<Map<String, dynamic>?>(
                    future: _forYear,
                    builder: (context, snap) {
                      final data = snap.data;
                      if (data == null) return const SizedBox.shrink();
                      final showStudyMaterial =
                          FeatureScope.watch(context).canSee('ethiopian');
                      final year = (data['year'] as num?)?.toInt();
                      final courses = ((data['courses'] as List?) ?? [])
                          .map((e) => CourseSummary.fromJson(
                              Map<String, dynamic>.from(e as Map)))
                          .toList();
                      final resources = ((data['resources'] as List?) ?? [])
                          .map((e) => ResourceSummary.fromJson(
                              Map<String, dynamic>.from(e as Map)))
                          .toList();
                      if (courses.isEmpty && resources.isEmpty) {
                        return const SizedBox.shrink();
                      }
                      return Column(
                        children: [
                          if (courses.isNotEmpty)
                            _Rail(
                              title: year != null
                                  ? 'For your year · Year $year'
                                  : 'For your year',
                              subtitle: 'Picked for the year you are studying.',
                              courses: courses,
                              onSeeAll: () => Navigator.pushNamed(
                                  context, '/recommendations'),
                            ),
                          if (resources.isNotEmpty && showStudyMaterial)
                            _ResourceRail(
                              title: 'Study material for your year',
                              resources: resources,
                              onSeeAll: () =>
                                  Navigator.pushNamed(context, '/ethiopian'),
                            ),
                        ],
                      );
                    },
                  ),
                  _NextCoursePanel(
                    signedIn: _signedIn,
                    downloaded: _libraryCounts?['downloaded'] ?? 0,
                    saved: _libraryCounts?['saved'] ?? 0,
                  ),
                  _Rail(
                    title: 'Top rated',
                    courses: feed.topRated,
                    onSeeAll: () => Navigator.pushNamed(context, '/browse',
                        arguments: {'sort': 'top-rated'}),
                  ),
                  if (feed.featuredPaths.isNotEmpty)
                    _PathsBand(paths: feed.featuredPaths),
                  FutureBuilder<List<CourseCollection>>(
                    future: _collections,
                    builder: (context, snap) {
                      final lists = snap.data;
                      if (lists == null || lists.isEmpty) {
                        return const SizedBox.shrink();
                      }
                      return _CollectionsBand(lists: lists);
                    },
                  ),
                  if (feed.categories.isNotEmpty)
                    _AllCategories(categories: feed.categories),
                  if (feed.lecturers.isNotEmpty)
                    _LecturerRail(lecturers: feed.lecturers),
                  if (feed.organizations.isNotEmpty)
                    _OrganizationRail(organizations: feed.organizations),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 44, 16, 8),
                    child: Center(
                      child: OutlinedButton.icon(
                        onPressed: () =>
                            Navigator.pushNamed(context, '/browse'),
                        icon: const Icon(LucideIcons.arrowRight, size: 15),
                        label: const Text('Browse all courses'),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(0, 48),
                          padding: const EdgeInsets.symmetric(horizontal: 32),
                          foregroundColor: AppColors.ink1,
                          side: const BorderSide(color: AppColors.border),
                          textStyle: const TextStyle(
                              fontSize: 13, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }

  List<CourseSummary> _trendSource(HomeFeed feed) {
    switch (_trendTab) {
      case 'top':
        return feed.topRated;
      case 'newest':
        return feed.latest;
      default:
        return feed.trending;
    }
  }
}

class _PromoBanner extends StatefulWidget {
  const _PromoBanner();

  @override
  State<_PromoBanner> createState() => _PromoBannerState();
}

/// A house promotion or in-house ad, mirroring the web's `PromoBanner`.
/// There is no third-party network: the row comes from Syncourse's own API, the
/// view counter is one POST, and the frequency cap is remembered on the device.
class _PromoBannerState extends State<_PromoBanner> {
  Map<String, dynamic>? _promo;
  bool _hidden = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  String _key(String id) => 'syncourse:promo:$id';

  Future<void> _load() async {
    try {
      final rows = await Api.promotions('home');
      final prefs = await SharedPreferences.getInstance();
      final now = DateTime.now().millisecondsSinceEpoch;
      Map<String, dynamic>? pick;
      for (final p in rows) {
        final id = p['id'] as String?;
        if (id == null) continue;
        final hours = (p['frequencyHours'] as num?)?.toInt() ?? 0;
        if (hours > 0) {
          final at = prefs.getInt(_key(id)) ?? 0;
          if (at > 0 && now - at < hours * 3600000) continue;
        }
        pick = p;
        break;
      }
      if (pick == null) return;
      final id = pick['id'] as String;
      await prefs.setInt(_key(id), now);
      unawaited(Api.promotionView(id).catchError((_) {}));
      if (mounted) setState(() => _promo = pick);
    } catch (_) {
      // A promotion is optional; a failed fetch simply shows nothing.
    }
  }

  Future<void> _open(Map<String, dynamic> p) async {
    final id = p['id'] as String?;
    if (id != null) {
      unawaited(Api.promotionClick(id).catchError((_) {}));
    }
    final link = (p['linkUrl'] as String?)?.trim() ?? '';
    if (link.isEmpty) return;
    if (link.startsWith('/')) {
      Navigator.pushNamed(context, link);
    } else if (link.startsWith('http')) {
      final uri = Uri.tryParse(link);
      if (uri != null) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = _promo;
    if (p == null || _hidden) return const SizedBox.shrink();
    final imageUrl = p['imageUrl'] as String?;
    final kind = p['kind'] as String? ?? 'promotion';
    final title = p['title'] as String? ?? '';
    final body = p['body'] as String? ?? '';
    final cta = p['ctaLabel'] as String? ?? '';
    final link = (p['linkUrl'] as String?)?.trim() ?? '';
    final external = link.startsWith('http');
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Material(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14),
          onTap: link.isEmpty ? null : () => _open(p),
          child: Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (imageUrl != null && imageUrl.isNotEmpty) ...[
                  ClipRRect(
                    borderRadius: BorderRadius.circular(10),
                    child: CoverPlate(
                      seed: 'promo',
                      imageUrl: imageUrl,
                      width: 64,
                      height: 64,
                      radius: 10,
                      glyph: '📣',
                    ),
                  ),
                  const SizedBox(width: 12),
                ],
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: AppColors.accentSoft,
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              kind == 'ad' ? 'Ad' : 'Promotion',
                              style: const TextStyle(
                                  fontSize: 9,
                                  fontWeight: FontWeight.w800,
                                  color: AppColors.accent),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: const TextStyle(
                                  fontSize: 13.5,
                                  fontWeight: FontWeight.w700,
                                  color: AppColors.text),
                            ),
                          ),
                        ],
                      ),
                      if (body.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(
                          body,
                          style: const TextStyle(
                              fontSize: 12, height: 1.5, color: AppColors.dim),
                        ),
                      ],
                      if (cta.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Text(
                          external ? '$cta ↗' : cta,
                          style: const TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w700,
                              color: AppColors.accent),
                        ),
                      ],
                    ],
                  ),
                ),
                IconButton(
                  tooltip: 'Dismiss',
                  onPressed: () => setState(() => _hidden = true),
                  icon: const Icon(Icons.close, size: 16, color: AppColors.dim),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _CategoryStrip extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    final items =
        <({String label, IconData? icon, String route, Object? args})>[
      (
        label: 'All',
        icon: Icons.menu_book_outlined,
        route: '/browse',
        args: null
      ),
      (
        label: 'Courses',
        icon: null,
        route: '/browse',
        args: {'type': 'course'}
      ),
      (
        label: 'Mini',
        icon: Icons.bolt,
        route: '/browse',
        args: {'type': 'mini-course'}
      ),
      (label: 'Resources', icon: null, route: '/resources', args: null),
      (label: 'Collections', icon: null, route: '/lists', args: null),
    ];
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 2),
      child: Row(
        children: [
          for (var i = 0; i < items.length; i++)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: GestureDetector(
                onTap: () => Navigator.pushNamed(context, items[i].route,
                    arguments: items[i].args),
                child: Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                  decoration: BoxDecoration(
                    color: i == 0 ? AppColors.accentSoft : Colors.transparent,
                    border: Border.all(
                        color: i == 0
                            ? AppColors.accent.withValues(alpha: .45)
                            : AppColors.border),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Row(
                    children: [
                      if (items[i].icon != null) ...[
                        Icon(items[i].icon,
                            size: 13,
                            color: i == 0 ? AppColors.accent : AppColors.ink4),
                        const SizedBox(width: 5),
                      ],
                      Text(
                        items[i].label,
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w600,
                          color: i == 0 ? AppColors.accent : AppColors.ink4,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// The featured carousel. This is the web's `.hero`: artwork fills the card, a
/// bottom-up shade keeps the type readable, and the content sits in the
/// bottom-left corner — rank pill, display title, meta line, lede, two actions.
/// It auto-advances every eight seconds and holds while the pointer is over it.
class _Hero extends StatefulWidget {
  const _Hero({required this.feed});
  final HomeFeed feed;

  @override
  State<_Hero> createState() => _HeroState();
}

class _HeroState extends State<_Hero> {
  final _controller = PageController();
  Timer? _timer;
  int _index = 0;
  bool _hold = false;
  late List<CourseSummary> _featured;

  @override
  void initState() {
    super.initState();
    final seen = <String>{};
    _featured = <CourseSummary>[];
    for (final c in [
      ...widget.feed.trending.take(4),
      ...widget.feed.topRated.take(3),
      ...widget.feed.latest.take(3),
    ]) {
      if (seen.add(c.id)) _featured.add(c);
    }
    _featured = _featured.take(6).toList();
    if (_featured.length > 1) {
      _timer = Timer.periodic(const Duration(seconds: 8), (_) {
        if (!mounted || _hold || !_controller.hasClients) return;
        final next = (_index + 1) % _featured.length;
        _controller.animateToPage(
          next,
          duration: const Duration(milliseconds: 500),
          curve: Curves.easeOutCubic,
        );
      });
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_featured.isEmpty) return const SizedBox.shrink();
    final size = MediaQuery.sizeOf(context);
    final wide = size.width >= kDesktopBreakpoint;
    // Web: height: min(62vw, 72vh, 680px); min-height: 460px.
    final byWidth = size.width * .62;
    final byHeight = size.height * .72;
    final raw = byWidth < byHeight ? byWidth : byHeight;
    final height = wide ? raw.clamp(460.0, 680.0).toDouble() : 392.0;

    return MouseRegion(
      onEnter: (_) => _hold = true,
      onExit: (_) => _hold = false,
      child: Column(
        children: [
          SizedBox(
            height: height,
            child: PageView.builder(
              controller: _controller,
              itemCount: _featured.length,
              onPageChanged: (i) => setState(() => _index = i),
              itemBuilder: (context, i) => Padding(
                padding: EdgeInsets.only(right: wide ? 0 : 10),
                child: _HeroCard(
                  course: _featured[i],
                  rank: i + 1,
                  wide: wide,
                ),
              ),
            ),
          ),
          if (_featured.length > 1) ...[
            const SizedBox(height: 12),
            Row(
              mainAxisAlignment:
                  wide ? MainAxisAlignment.end : MainAxisAlignment.center,
              children: [
                for (var i = 0; i < _featured.length; i++)
                  GestureDetector(
                    onTap: () => _controller.animateToPage(i,
                        duration: const Duration(milliseconds: 350),
                        curve: Curves.easeOutCubic),
                    child: AnimatedContainer(
                      duration: const Duration(milliseconds: 200),
                      margin: const EdgeInsets.symmetric(horizontal: 3.5),
                      width: i == _index ? 22 : 7,
                      height: 7,
                      decoration: BoxDecoration(
                        color: i == _index
                            ? AppColors.text
                            : const Color(0x52F5F2EA),
                        borderRadius: BorderRadius.circular(999),
                      ),
                    ),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

class _HeroCard extends StatelessWidget {
  const _HeroCard({
    required this.course,
    required this.rank,
    required this.wide,
  });
  final CourseSummary course;
  final int rank;
  final bool wide;

  @override
  Widget build(BuildContext context) {
    final pad = wide ? 36.0 : 18.0;
    return GestureDetector(
      onTap: () => Navigator.pushNamed(context, '/courses/${course.slug}'),
      child: Container(
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(AppRadius.xxl),
          border: Border.all(color: AppColors.border),
          boxShadow: AppShadows.e2,
        ),
        clipBehavior: Clip.antiAlias,
        child: Stack(
          fit: StackFit.expand,
          children: [
            CoverPlate(
              seed: course.slug,
              imageUrl: course.thumbnailUrl,
              radius: 0,
              glyph: course.isMini ? '⚡' : '🎓',
            ),
            // Desktop: the web puts the art on the right and fades the left
            // third to near-black, so the title never sits on a busy photo.
            if (wide)
              const DecoratedBox(
                decoration: BoxDecoration(gradient: AppGradients.heroScrim),
              ),
            // Both layouts still need the bottom shade for the actions.
            const DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.bottomCenter,
                  end: Alignment.topCenter,
                  colors: [
                    Color(0xFF0E0E0D),
                    Color(0xD10E0E0D),
                    Color(0x400E0E0D),
                    Color(0x000E0E0D),
                  ],
                  stops: [0, .26, .55, .78],
                ),
              ),
            ),
            Positioned(
              left: pad,
              bottom: pad,
              right: wide ? null : pad,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: wide ? 520 : 900),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: AppColors.accent,
                        borderRadius: BorderRadius.circular(AppRadius.full),
                      ),
                      child: Text(
                        '#$rank today',
                        style: const TextStyle(
                          fontSize: 13,
                          fontWeight: FontWeight.w800,
                          height: 1,
                          color: Color(0xFF0E0E0D),
                        ),
                      ),
                    ),
                    const SizedBox(height: 14),
                    Text(
                      course.title,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: 'Lufga',
                        fontSize: wide ? 40 : 28,
                        height: 1.05,
                        fontWeight: FontWeight.w600,
                        letterSpacing: wide ? -1.4 : -0.9,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(height: 12),
                    _HeroMetaRow(course: course),
                    const SizedBox(height: 10),
                    Text(
                      course.description.isEmpty
                          ? 'A hands-on course for engineers who care about the details users can feel.'
                          : course.description,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 14.5,
                        height: 1.45,
                        fontWeight: FontWeight.w500,
                        color: Color(0xD9FFFFFF),
                      ),
                    ),
                    const SizedBox(height: 18),
                    Row(
                      children: [
                        FilledButton.icon(
                          onPressed: () => Navigator.pushNamed(
                              context, '/courses/${course.slug}'),
                          icon: const Icon(LucideIcons.play, size: 21),
                          label: const Text('Start learning'),
                          style: FilledButton.styleFrom(
                            backgroundColor: const Color(0xFFF5F2EA),
                            foregroundColor: const Color(0xFF141311),
                            minimumSize: const Size(0, 48),
                            padding: const EdgeInsets.symmetric(horizontal: 26),
                            textStyle: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                              letterSpacing: -.2,
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        TextButton.icon(
                          onPressed: () => Navigator.pushNamed(
                              context, '/courses/${course.slug}',
                              arguments: {'openDownloads': true}),
                          icon: const Icon(LucideIcons.download, size: 19),
                          label: const Text('Download'),
                          style: TextButton.styleFrom(
                            backgroundColor: const Color(0x29FFFFFF),
                            foregroundColor: Colors.white,
                            minimumSize: const Size(0, 48),
                            padding: const EdgeInsets.symmetric(horizontal: 20),
                            shape: const StadiumBorder(),
                            textStyle: const TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The web's `.detail-meta` under a hero title: rating, level, duration,
/// lesson count and the first category, separated by a faint middot.
class _HeroMetaRow extends StatelessWidget {
  const _HeroMetaRow({required this.course});
  final CourseSummary course;

  @override
  Widget build(BuildContext context) {
    final parts = <Widget>[
      if (course.ratingCount > 0)
        Row(mainAxisSize: MainAxisSize.min, children: [
          const Icon(LucideIcons.star, size: 15, color: Color(0xFFFBBF24)),
          const SizedBox(width: 4),
          Text(course.ratingAvg.toStringAsFixed(1),
              style:
                  const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
        ]),
      if (course.level.isNotEmpty) Text(course.level),
      if (course.durationText.isNotEmpty) Text(course.durationText),
      if (course.lessonCount > 0) Text('${course.lessonCount} lessons'),
      if (course.categoryNames.isNotEmpty) Text(course.categoryNames.first),
    ];
    return Wrap(
      spacing: 8,
      runSpacing: 4,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        for (var i = 0; i < parts.length; i++) ...[
          if (i > 0)
            const Text('·',
                style: TextStyle(fontSize: 13, color: Color(0x73FFFFFF))),
          DefaultTextStyle.merge(
            style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w600,
              color: Color(0xD9FFFFFF),
            ),
            child: parts[i],
          ),
        ],
      ],
    );
  }
}

class _TrendTabs extends StatelessWidget {
  const _TrendTabs({required this.value, required this.onChanged});
  final String value;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    const tabs = [
      (value: 'popular', label: 'Popular'),
      (value: 'top', label: 'Top rated'),
      (value: 'newest', label: 'Newest'),
    ];
    return PopupMenuButton<String>(
      onSelected: onChanged,
      color: AppColors.surfaceRaised,
      itemBuilder: (_) => [
        for (final t in tabs)
          PopupMenuItem(
            value: t.value,
            child: Text(t.label,
                style: TextStyle(
                    fontSize: 12.5,
                    color:
                        t.value == value ? AppColors.accent : AppColors.ink2)),
          ),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 7),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              tabs.firstWhere((t) => t.value == value).label,
              style: const TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.ink2),
            ),
            const Icon(LucideIcons.chevronDown, size: 16, color: AppColors.dim),
          ],
        ),
      ),
    );
  }
}

class _Rail extends StatelessWidget {
  const _Rail({
    required this.title,
    required this.courses,
    this.subtitle,
    this.onSeeAll,
    this.trailing,
  });

  final String title;
  final String? subtitle;
  final List<CourseSummary> courses;
  final VoidCallback? onSeeAll;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: title,
          subtitle: subtitle,
          onSeeAll: onSeeAll,
          trailing: trailing,
        ),
        SizedBox(
          height: wide ? 336 : 280,
          child: courses.isEmpty
              ? const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16),
                  child: Center(
                      child: Text('Nothing here yet',
                          style:
                              TextStyle(fontSize: 12.5, color: AppColors.dim))),
                )
              : ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: courses.length,
                  separatorBuilder: (_, __) => const SizedBox(width: 12),
                  itemBuilder: (context, i) => CoursePoster(
                    course: courses[i],
                    width: wide ? 184 : 142,
                    showRank: title.startsWith('Top 10'),
                    rankOverride: i + 1,
                  ),
                ),
        ),
      ],
    );
  }
}

class _ResourceRail extends StatelessWidget {
  const _ResourceRail({
    required this.title,
    required this.resources,
    this.onSeeAll,
  });

  final String title;
  final List<ResourceSummary> resources;
  final VoidCallback? onSeeAll;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: title,
          onSeeAll: onSeeAll,
        ),
        SizedBox(
          height: wide ? 300 : 250,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: resources.length,
            separatorBuilder: (_, __) => const SizedBox(width: 12),
            itemBuilder: (_, i) => SizedBox(
              width: wide ? 200 : 168,
              child: ResourceTile(resource: resources[i]),
            ),
          ),
        ),
      ],
    );
  }
}

class _WideRail extends StatelessWidget {
  const _WideRail({
    required this.title,
    required this.subtitle,
    required this.courses,
    required this.onSeeAll,
  });

  final String title, subtitle;
  final List<CourseSummary> courses;
  final VoidCallback onSeeAll;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(title: title, subtitle: subtitle, onSeeAll: onSeeAll),
        SizedBox(
          height: 150,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: courses.length,
            separatorBuilder: (_, __) => const SizedBox(width: 10),
            itemBuilder: (context, i) {
              final c = courses[i];
              return GestureDetector(
                onTap: () => Navigator.pushNamed(context, '/courses/${c.slug}'),
                child: SizedBox(
                  width: 236,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      CoverPlate(
                        seed: c.slug,
                        imageUrl: c.thumbnailUrl,
                        width: 236,
                        height: 150,
                        radius: 12,
                        glyph: c.isMini ? '⚡' : '🎓',
                      ),
                      const DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: LinearGradient(
                            begin: Alignment.topCenter,
                            end: Alignment.bottomCenter,
                            colors: [Colors.transparent, Color(0xD9000000)],
                          ),
                        ),
                      ),
                      Positioned(
                        left: 12,
                        right: 12,
                        bottom: 11,
                        child: Text(
                          c.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 13,
                            height: 1.2,
                            fontWeight: FontWeight.w800,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _CategoryRow extends StatefulWidget {
  const _CategoryRow({required this.categories});
  final List<CategoryRow> categories;

  @override
  State<_CategoryRow> createState() => _CategoryRowState();
}

class _CategoryRowState extends State<_CategoryRow> {
  late final List<CategoryRow> _cats = ([...widget.categories]
    ..sort((a, b) => b.courseCount.compareTo(a.courseCount)));
  late String _slug = _cats.first.slug;
  List<CourseSummary> _courses = const [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  Future<void> _fetch() async {
    setState(() => _loading = true);
    try {
      final rows = await Api.browse(category: _slug, limit: 12);
      if (!mounted) return;
      setState(() {
        _courses = rows;
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Explore by category',
          onSeeAll: () => Navigator.pushNamed(context, '/browse',
              arguments: {'category': _slug}),
          trailing: PopupMenuButton<String>(
            color: AppColors.surfaceRaised,
            onSelected: (v) {
              setState(() => _slug = v);
              _fetch();
            },
            itemBuilder: (_) => [
              for (final c in _cats)
                PopupMenuItem(
                    value: c.slug,
                    child: Text('${c.name} (${c.courseCount})',
                        style: const TextStyle(
                            fontSize: 12.5, color: AppColors.ink2))),
            ],
            child: _DropdownChip(label: _currentName),
          ),
        ),
        SizedBox(
          height: wide ? 336 : 280,
          child: _loading
              ? const Center(
                  child: SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2)))
              : ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: _courses.length,
                  separatorBuilder: (_, __) => const SizedBox(width: 12),
                  itemBuilder: (_, i) => CoursePoster(
                      course: _courses[i], width: wide ? 184 : 142),
                ),
        ),
      ],
    );
  }

  String get _currentName => widget.categories
      .firstWhere((c) => c.slug == _slug, orElse: () => widget.categories.first)
      .name;
}

class _InstructorRow extends StatefulWidget {
  const _InstructorRow({required this.lecturers});
  final List<LecturerRow> lecturers;

  @override
  State<_InstructorRow> createState() => _InstructorRowState();
}

class _InstructorRowState extends State<_InstructorRow> {
  late final List<LecturerRow> _people = ([...widget.lecturers]
    ..sort((a, b) => b.courseCount.compareTo(a.courseCount)));
  late String _slug = _people.first.slug;
  List<CourseSummary> _courses = const [];
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  Future<void> _fetch() async {
    setState(() => _loading = true);
    try {
      final rows = await Api.browse(lecturer: _slug, limit: 12);
      if (!mounted) return;
      setState(() {
        _courses = rows;
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'By instructor',
          onSeeAll: () => Navigator.pushNamed(context, '/lecturers/$_slug'),
          trailing: PopupMenuButton<String>(
            color: AppColors.surfaceRaised,
            onSelected: (v) {
              setState(() => _slug = v);
              _fetch();
            },
            itemBuilder: (_) => [
              for (final l in _people)
                PopupMenuItem(
                    value: l.slug,
                    child: Text(l.name,
                        style: const TextStyle(
                            fontSize: 12.5, color: AppColors.ink2))),
            ],
            child: _DropdownChip(label: _currentName),
          ),
        ),
        SizedBox(
          height: wide ? 336 : 280,
          child: _loading
              ? const Center(
                  child: SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2)))
              : ListView.separated(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  itemCount: _courses.length,
                  separatorBuilder: (_, __) => const SizedBox(width: 12),
                  itemBuilder: (_, i) => CoursePoster(
                      course: _courses[i], width: wide ? 184 : 142),
                ),
        ),
      ],
    );
  }

  String get _currentName => _people
      .firstWhere((l) => l.slug == _slug, orElse: () => _people.first)
      .name;
}

class _BestOfRow extends StatefulWidget {
  const _BestOfRow({required this.bestOf});
  final List<Map<String, dynamic>> bestOf;

  @override
  State<_BestOfRow> createState() => _BestOfRowState();
}

class _BestOfRowState extends State<_BestOfRow> {
  late int _index = 0;

  late final List<Map<String, dynamic>> _orgs = ([...widget.bestOf]..sort(
      (a, b) => (((b['courses'] as List?) ?? []).length)
          .compareTo(((a['courses'] as List?) ?? []).length)));

  Map<String, dynamic> get _active {
    final withCourses =
        _orgs.where((o) => ((o['courses'] as List?) ?? []).isNotEmpty).toList();
    final rows = withCourses.isEmpty ? _orgs : withCourses;
    return rows[_index.clamp(0, rows.length - 1)];
  }

  @override
  Widget build(BuildContext context) {
    final courses = ((_active['courses'] as List?) ?? [])
        .map((e) => CourseSummary.fromJson(Map<String, dynamic>.from(e as Map)))
        .toList();
    final options =
        _orgs.where((o) => ((o['courses'] as List?) ?? []).isNotEmpty).toList();
    if (options.isEmpty) return const SizedBox.shrink();
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Best of',
          onSeeAll: () =>
              Navigator.pushNamed(context, '/organizations/${_active['slug']}'),
          trailing: PopupMenuButton<int>(
            color: AppColors.surfaceRaised,
            onSelected: (v) => setState(() => _index = v),
            itemBuilder: (_) => [
              for (var i = 0; i < options.length; i++)
                PopupMenuItem(
                    value: i,
                    child: Text(options[i]['name'] as String? ?? '',
                        style: const TextStyle(
                            fontSize: 12.5, color: AppColors.ink2))),
            ],
            child: _DropdownChip(label: _active['name'] as String? ?? ''),
          ),
        ),
        SizedBox(
          height: wide ? 336 : 280,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: courses.length,
            separatorBuilder: (_, __) => const SizedBox(width: 12),
            itemBuilder: (_, i) =>
                CoursePoster(course: courses[i], width: wide ? 184 : 142),
          ),
        ),
      ],
    );
  }
}

class _DropdownChip extends StatelessWidget {
  const _DropdownChip({required this.label});
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 110),
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.ink2),
            ),
          ),
          const Icon(LucideIcons.chevronDown, size: 15, color: AppColors.dim),
        ],
      ),
    );
  }
}

/// The web's `Lecturers` rail: tall portrait cards, a ringed avatar, the name,
/// a mono `LECTURER` eyebrow and the course count. This is a people rail, not a
/// filtered course rail — tapping a card opens that lecturer.
class _LecturerRail extends StatelessWidget {
  const _LecturerRail({required this.lecturers});
  final List<LecturerRow> lecturers;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    final width = wide ? 156.0 : 128.0;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Lecturers',
          onSeeAll: () => Navigator.pushNamed(context, '/lecturers'),
        ),
        SizedBox(
          height: wide ? 248 : 214,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: lecturers.length,
            separatorBuilder: (_, __) => const SizedBox(width: 12),
            itemBuilder: (context, i) => _PersonCard(
              name: lecturers[i].name,
              imageUrl: lecturers[i].photoUrl,
              role: 'LECTURER',
              count: lecturers[i].courseCount,
              width: width,
              round: true,
              onTap: () => Navigator.pushNamed(
                  context, '/lecturers/${lecturers[i].slug}'),
            ),
          ),
        ),
      ],
    );
  }
}

/// The web's `Channels & schools` rail: the same card shape, a square logo and
/// a `PUBLISHER` eyebrow.
class _OrganizationRail extends StatelessWidget {
  const _OrganizationRail({required this.organizations});
  final List<OrganizationRow> organizations;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    final width = wide ? 190.0 : 150.0;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Channels & schools',
          onSeeAll: () => Navigator.pushNamed(context, '/organizations'),
        ),
        SizedBox(
          height: wide ? 248 : 214,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: organizations.length,
            separatorBuilder: (_, __) => const SizedBox(width: 12),
            itemBuilder: (context, i) => _PersonCard(
              name: organizations[i].name,
              imageUrl: organizations[i].logoUrl,
              role: 'PUBLISHER',
              count: organizations[i].courseCount,
              width: width,
              round: false,
              onTap: () => Navigator.pushNamed(
                  context, '/organizations/${organizations[i].slug}'),
            ),
          ),
        ),
      ],
    );
  }
}

class _PersonCard extends StatefulWidget {
  const _PersonCard({
    required this.name,
    required this.imageUrl,
    required this.role,
    required this.count,
    required this.width,
    required this.round,
    required this.onTap,
  });

  final String name;
  final String? imageUrl;
  final String role;
  final int count;
  final double width;
  final bool round;
  final VoidCallback onTap;

  @override
  State<_PersonCard> createState() => _PersonCardState();
}

class _PersonCardState extends State<_PersonCard> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final initial = widget.name.trim().isEmpty
        ? '?'
        : widget.name.trim().substring(0, 1).toUpperCase();
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: widget.onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          curve: Curves.easeOut,
          width: widget.width,
          transform: Matrix4.translationValues(0, _hover ? -3 : 0, 0),
          padding: const EdgeInsets.fromLTRB(12, 16, 12, 14),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFF1B1916), Color(0xFF100F0D)],
            ),
            borderRadius: BorderRadius.circular(AppRadius.lg),
            border: Border.all(
              color: _hover ? AppColors.accentLine : AppColors.border,
            ),
            boxShadow: _hover ? AppShadows.e3 : null,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 66,
                height: 66,
                decoration: BoxDecoration(
                  color: const Color(0xFF211E1A),
                  borderRadius:
                      BorderRadius.circular(widget.round ? 999 : AppRadius.xl),
                  border: Border.all(
                    color: _hover ? AppColors.accent : const Color(0x47E8A13A),
                    width: 1.5,
                  ),
                ),
                clipBehavior: Clip.antiAlias,
                child: (widget.imageUrl ?? '').isEmpty
                    ? Center(
                        child: Text(
                          initial,
                          style: const TextStyle(
                            fontFamily: 'Lufga',
                            fontSize: 22,
                            fontWeight: FontWeight.w700,
                            color: AppColors.accent,
                          ),
                        ),
                      )
                    : Image.network(
                        widget.imageUrl!,
                        fit: BoxFit.cover,
                        errorBuilder: (_, __, ___) => Center(
                          child: Text(
                            initial,
                            style: const TextStyle(
                              fontFamily: 'Lufga',
                              fontSize: 22,
                              fontWeight: FontWeight.w700,
                              color: AppColors.accent,
                            ),
                          ),
                        ),
                      ),
              ),
              const SizedBox(height: 12),
              Text(
                widget.name,
                maxLines: 2,
                textAlign: TextAlign.center,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                  fontSize: 13,
                  height: 1.3,
                  fontWeight: FontWeight.w700,
                  color: AppColors.text,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                widget.role,
                style: const TextStyle(
                  fontFamily: 'GeistMono',
                  fontSize: 9,
                  fontWeight: FontWeight.w500,
                  letterSpacing: 1,
                  color: AppColors.accent,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                '${widget.count} course${widget.count == 1 ? '' : 's'}',
                style: const TextStyle(fontSize: 10, color: AppColors.ink5),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The web's `Browse all categories` grid — the last block before the footer.
class _AllCategories extends StatelessWidget {
  const _AllCategories({required this.categories});
  final List<CategoryRow> categories;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Browse all categories',
          padding: const EdgeInsets.fromLTRB(16, 36, 16, 14),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: LayoutBuilder(
            builder: (context, box) {
              final columns = box.maxWidth >= 1100
                  ? 4
                  : box.maxWidth >= 760
                      ? 3
                      : 2;
              final gap = 12.0;
              final width = (box.maxWidth - gap * (columns - 1)) / columns;
              return Wrap(
                spacing: gap,
                runSpacing: gap,
                children: [
                  for (final c in categories)
                    _CategoryCard(category: c, width: width),
                ],
              );
            },
          ),
        ),
      ],
    );
  }
}

class _CategoryCard extends StatefulWidget {
  const _CategoryCard({required this.category, required this.width});
  final CategoryRow category;
  final double width;

  @override
  State<_CategoryCard> createState() => _CategoryCardState();
}

class _CategoryCardState extends State<_CategoryCard> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.category;
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: () => Navigator.pushNamed(context, '/browse',
            arguments: {'category': c.slug}),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          width: widget.width,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
          decoration: BoxDecoration(
            color: _hover ? AppColors.surfaceRaised : AppColors.surface,
            borderRadius: BorderRadius.circular(AppRadius.md),
            border: Border.all(
              color: _hover ? AppColors.accentLine : AppColors.border,
            ),
          ),
          child: Row(
            children: [
              Text((c.icon ?? '').isEmpty ? '📚' : c.icon!,
                  style: const TextStyle(fontSize: 18)),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      c.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w700,
                        color: AppColors.text,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${c.courseCount} courses',
                      style: const TextStyle(
                          fontSize: 10.5, color: AppColors.ink5),
                    ),
                  ],
                ),
              ),
              const Icon(LucideIcons.chevronRight,
                  size: 18, color: AppColors.ink5),
            ],
          ),
        ),
      ),
    );
  }
}

/// The reading shelf from the web's `HomeResources`: one wide spotlight, four
/// landscape tiles and a tab strip that filters locally by resource type.
class _ResourcesBand extends StatefulWidget {
  const _ResourcesBand({required this.data});
  final ResourceList data;

  @override
  State<_ResourcesBand> createState() => _ResourcesBandState();
}

class _ResourcesBandState extends State<_ResourcesBand> {
  static const _types = ['cheat-sheet', 'roadmap', 'note'];
  String _type = '';

  static String _label(String t) => switch (t) {
        'cheat-sheet' => 'Cheat-sheets',
        'roadmap' => 'Roadmaps',
        _ => 'Notes',
      };

  static IconData _icon(String t) => switch (t) {
        'cheat-sheet' => LucideIcons.fileText,
        'roadmap' => LucideIcons.map,
        _ => LucideIcons.notebook,
      };

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    final counts = widget.data.counts;
    final total = counts.values.fold<int>(0, (a, b) => a + b);
    final shown = widget.data.results
        .where((r) => _type.isEmpty || r.type == _type)
        .toList();
    if (shown.isEmpty) return const SizedBox.shrink();
    final lead = shown.first;
    final rest = shown.skip(1).take(4).toList();

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 46, 16, 0),
      child: Container(
        padding: EdgeInsets.all(wide ? 24 : 16),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF1C1A16), Color(0xFF100F0D)],
          ),
          borderRadius: BorderRadius.circular(wide ? 22 : 18),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (wide)
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(child: _head()),
                  const SizedBox(width: 20),
                  _libraryButton(),
                ],
              )
            else ...[
              _head(),
              const SizedBox(height: 14),
              SizedBox(width: double.infinity, child: _libraryButton()),
            ],
            const SizedBox(height: 18),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _tab('', 'All', total, LucideIcons.layoutGrid),
                for (final t in _types)
                  if ((counts[t] ?? 0) > 0)
                    _tab(t, _label(t), counts[t] ?? 0, _icon(t)),
              ],
            ),
            const SizedBox(height: 16),
            if (wide && rest.length >= 4)
              SizedBox(
                height: 366,
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Expanded(
                      flex: 2,
                      child: _ResourceSpotlight(resource: lead),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      flex: 2,
                      child: Column(
                        children: [
                          Expanded(
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Expanded(
                                    child: ResourceTile(resource: rest[0])),
                                const SizedBox(width: 14),
                                Expanded(
                                    child: ResourceTile(resource: rest[1])),
                              ],
                            ),
                          ),
                          const SizedBox(height: 14),
                          Expanded(
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                Expanded(
                                    child: ResourceTile(resource: rest[2])),
                                const SizedBox(width: 14),
                                Expanded(
                                    child: ResourceTile(resource: rest[3])),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              )
            else
              SizedBox(
                height: 190,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: shown.length,
                  separatorBuilder: (_, __) => const SizedBox(width: 10),
                  itemBuilder: (_, i) => SizedBox(
                    width: 168,
                    child: ResourceTile(resource: shown[i]),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _head() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          'RESOURCE LIBRARY',
          style: TextStyle(
            fontFamily: 'GeistMono',
            fontSize: 9.5,
            fontWeight: FontWeight.w600,
            letterSpacing: 1.4,
            color: AppColors.accent,
          ),
        ),
        const SizedBox(height: 9),
        const Text(
          'Cheat-sheets, roadmaps & notes',
          style: TextStyle(
            fontFamily: 'Lufga',
            fontSize: 25,
            height: 1.1,
            fontWeight: FontWeight.w700,
            letterSpacing: -.8,
            color: AppColors.text,
          ),
        ),
        const SizedBox(height: 9),
        ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: const Text(
            'The short things you keep open in a second tab. Every one is '
            'published in full here — read it on the page, then take the '
            'files with you.',
            style: TextStyle(fontSize: 12, height: 1.65, color: AppColors.dim),
          ),
        ),
      ],
    );
  }

  Widget _libraryButton() {
    return FilledButton.icon(
      onPressed: () => Navigator.pushNamed(context, '/resources'),
      icon: const Icon(LucideIcons.arrowRight, size: 14),
      label: const Text('Open the library'),
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.accent,
        foregroundColor: const Color(0xFF161310),
        minimumSize: const Size(0, 42),
        padding: const EdgeInsets.symmetric(horizontal: 18),
        textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.full),
        ),
      ),
    );
  }

  Widget _tab(String value, String label, int count, IconData icon) {
    final active = _type == value;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: () => setState(() => _type = value),
        borderRadius: BorderRadius.circular(AppRadius.full),
        hoverColor: const Color(0x14FFFFFF),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 140),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(
            color: active ? const Color(0x1FE8A13A) : const Color(0x0DFFFFFF),
            borderRadius: BorderRadius.circular(AppRadius.full),
            border: Border.all(
              color: active ? AppColors.accentLine : AppColors.hairline,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon,
                  size: 13, color: active ? AppColors.accent : AppColors.ink4),
              const SizedBox(width: 6),
              Text(
                label,
                style: TextStyle(
                  fontSize: 11.5,
                  fontWeight: active ? FontWeight.w700 : FontWeight.w600,
                  color: active ? AppColors.accent : AppColors.ink4,
                ),
              ),
              if (count > 0) ...[
                const SizedBox(width: 6),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                  decoration: BoxDecoration(
                    color: active
                        ? const Color(0x33E8A13A)
                        : const Color(0x14FFFFFF),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    '$count',
                    style: TextStyle(
                      fontSize: 9.5,
                      fontWeight: FontWeight.w700,
                      color: active ? AppColors.accent : AppColors.ink4,
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// The lead resource: a 16:8.2 crop, the type kicker, then the summary that
/// the narrow tiles have no room for.
class _ResourceSpotlight extends StatelessWidget {
  const _ResourceSpotlight({required this.resource});
  final ResourceSummary resource;

  @override
  Widget build(BuildContext context) {
    final r = resource;
    final category = r.category?['name'] as String?;
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: () => Navigator.pushNamed(context, '/resources/${r.slug}'),
        borderRadius: BorderRadius.circular(16),
        child: Container(
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xFF221F1A), Color(0xFF100F0D)],
            ),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: AppColors.border),
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                height: 196,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    CoverPlate(
                      seed: r.slug,
                      imageUrl: r.coverUrl,
                      radius: 0,
                      glyph: r.type == 'roadmap'
                          ? '🗺️'
                          : r.type == 'cheat-sheet'
                              ? '📄'
                              : '📝',
                    ),
                    const DecoratedBox(
                      decoration: BoxDecoration(
                        gradient: LinearGradient(
                          begin: Alignment.topCenter,
                          end: Alignment.bottomCenter,
                          colors: [Color(0x1A000000), Color(0xCC0A0908)],
                          stops: [0, 1],
                        ),
                      ),
                    ),
                    Positioned(
                      left: 12,
                      top: 12,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 10, vertical: 5),
                        decoration: BoxDecoration(
                          color: const Color(0xBD0A0908),
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: AppColors.hairline),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              r.type == 'roadmap'
                                  ? LucideIcons.map
                                  : r.type == 'cheat-sheet'
                                      ? LucideIcons.fileText
                                      : LucideIcons.notebook,
                              size: 11,
                              color: AppColors.accent,
                            ),
                            const SizedBox(width: 5),
                            Text(
                              r.typeLabel.toUpperCase(),
                              style: const TextStyle(
                                fontFamily: 'GeistMono',
                                fontSize: 9,
                                fontWeight: FontWeight.w700,
                                letterSpacing: .8,
                                color: AppColors.accent,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    if (r.isPremium)
                      Positioned(
                        right: 12,
                        top: 12,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 9, vertical: 4),
                          decoration: BoxDecoration(
                            color: AppColors.accent,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: const Text(
                            'Premium',
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w800,
                              color: Color(0xFF161310),
                            ),
                          ),
                        ),
                      ),
                    if (r.isNew)
                      Positioned(
                        left: 12,
                        bottom: 12,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 9, vertical: 4),
                          decoration: BoxDecoration(
                            color: AppColors.success,
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: const Text(
                            'NEW',
                            style: TextStyle(
                              fontSize: 9.5,
                              fontWeight: FontWeight.w800,
                              letterSpacing: .4,
                              color: Color(0xFF10231A),
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(18, 14, 18, 16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        r.title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 18,
                          height: 1.26,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -.3,
                          color: AppColors.text,
                        ),
                      ),
                      if ((r.summary ?? '').isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Text(
                          r.summary!,
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11.5,
                            height: 1.6,
                            color: AppColors.dim,
                          ),
                        ),
                      ],
                      const Spacer(),
                      Row(
                        children: [
                          _meta(
                              LucideIcons.clock3, '${r.readMinutes} min read'),
                          if (r.mediaCount > 0) ...[
                            const SizedBox(width: 12),
                            _meta(
                              LucideIcons.paperclip,
                              '${r.mediaCount} file${r.mediaCount == 1 ? '' : 's'}',
                            ),
                          ],
                          const SizedBox(width: 12),
                          _meta(LucideIcons.eye, _compact(r.viewCount)),
                          if (category != null && category.isNotEmpty) ...[
                            const SizedBox(width: 10),
                            Flexible(
                              child: Container(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: const Color(0x0FFFFFFF),
                                  borderRadius: BorderRadius.circular(999),
                                ),
                                child: Text(
                                  category,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(
                                      fontSize: 9.5, color: AppColors.ink4),
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _meta(IconData icon, String label) => Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 10, color: AppColors.ink5),
          const SizedBox(width: 4),
          Text(label,
              style: const TextStyle(fontSize: 10, color: AppColors.ink5)),
        ],
      );
}

String _compact(int n) {
  if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(1)}m';
  if (n >= 1000) return '${(n / 1000).toStringAsFixed(n >= 10000 ? 0 : 1)}k';
  return '$n';
}

class _NextCoursePanel extends StatelessWidget {
  const _NextCoursePanel({
    required this.signedIn,
    this.downloaded = 0,
    this.saved = 0,
  });
  final bool signedIn;
  final int downloaded, saved;

  @override
  Widget build(BuildContext context) {
    final marked = downloaded + saved;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 34, 16, 0),
      child: Container(
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(16),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('YOUR NEXT COURSE',
                style: TextStyle(
                    fontSize: 9.5,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 1.2,
                    color: AppColors.accent)),
            const SizedBox(height: 7),
            Text(
              signedIn
                  ? 'Pick up where you left off.'
                  : 'Recommendations made for your pace.',
              style: const TextStyle(
                  fontSize: 19,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.3,
                  color: AppColors.text),
            ),
            const SizedBox(height: 6),
            Text(
              signedIn
                  ? 'Rate what you learn and Syncourse keeps your next picks fresh.'
                  : 'Sign in, then learn and rate what you love. Syncourse learns the topics and lecturers you gravitate toward, then keeps a fresh set of picks ready.',
              style: const TextStyle(
                  fontSize: 12.5, height: 1.55, color: AppColors.dim),
            ),
            if (signedIn) ...[
              const SizedBox(height: 16),
              ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 360),
                child: Column(
                  children: [
                    _ProgressRow(
                        label: 'Downloaded', value: downloaded, total: marked),
                    const SizedBox(height: 10),
                    _ProgressRow(
                        label: 'Saved for later', value: saved, total: marked),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 14),
            FilledButton(
              onPressed: () => Navigator.pushNamed(
                  context, signedIn ? '/my-learning' : '/auth'),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(signedIn ? 'Open your library' : 'Sign in'),
                  const SizedBox(width: 6),
                  const Icon(Icons.arrow_forward, size: 15),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _ProgressRow extends StatelessWidget {
  const _ProgressRow({
    required this.label,
    required this.value,
    required this.total,
  });
  final String label;
  final int value, total;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label,
                style: const TextStyle(fontSize: 12, color: AppColors.ink4)),
            Text(
              total > 0 ? '$value/$total' : '$value',
              style: const TextStyle(fontSize: 12, color: AppColors.ink4),
            ),
          ],
        ),
        const SizedBox(height: 5),
        ClipRRect(
          borderRadius: BorderRadius.circular(999),
          child: LinearProgressIndicator(
            value: total > 0 ? value / total : 0,
            minHeight: 6,
            backgroundColor: AppColors.surfaceRaised,
            valueColor: const AlwaysStoppedAnimation<Color>(AppColors.accent),
          ),
        ),
      ],
    );
  }
}

class _PathsBand extends StatelessWidget {
  const _PathsBand({required this.paths});
  final List<LearningPathRow> paths;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SectionHead(
          title: 'Featured learning paths',
          subtitle: 'Follow a route from first lesson to last.',
          onSeeAll: () => Navigator.pushNamed(context, '/paths'),
        ),
        SizedBox(
          height: 178,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            itemCount: paths.length,
            separatorBuilder: (_, __) => const SizedBox(width: 11),
            itemBuilder: (_, i) {
              final p = paths[i];
              return GestureDetector(
                onTap: () => Navigator.pushNamed(context, '/paths/${p.id}'),
                child: Container(
                  width: 220,
                  padding: const EdgeInsets.all(13),
                  decoration: BoxDecoration(
                    color: AppColors.surface,
                    border: Border.all(color: AppColors.border),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          for (final c in p.courses.take(4))
                            Padding(
                              padding: const EdgeInsets.only(right: 4),
                              child: CoverPlate(
                                seed: c.slug,
                                imageUrl: c.thumbnailUrl,
                                width: 30,
                                height: 38,
                                radius: 4,
                                glyph: '🎓',
                              ),
                            ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Expanded(
                        child: Text(
                          p.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 14,
                              height: 1.25,
                              fontWeight: FontWeight.w800,
                              color: AppColors.ink1),
                        ),
                      ),
                      Text(
                        '${p.courseCount} courses',
                        style: const TextStyle(
                            fontSize: 10.5, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

/// The community shelves band from the web's `HomeCollections`: a panel of
/// three-pane cover strips, each naming the pile someone else built, plus an
/// invitation tile at the end so a young library never reads as empty.
class _CollectionsBand extends StatelessWidget {
  const _CollectionsBand({required this.lists});
  final List<CourseCollection> lists;

  @override
  Widget build(BuildContext context) {
    final wide = MediaQuery.sizeOf(context).width >= kDesktopBreakpoint;
    final shown = lists.where((l) => l.itemCount > 0).take(8).toList();
    if (shown.isEmpty) return const SizedBox.shrink();

    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 46, 16, 0),
      child: Container(
        padding: EdgeInsets.all(wide ? 24 : 16),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF1C1A16), Color(0xFF100F0D)],
          ),
          borderRadius: BorderRadius.circular(wide ? 22 : 18),
          border: Border.all(color: AppColors.border),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (wide)
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Expanded(child: _head()),
                  const SizedBox(width: 20),
                  _allButton(context),
                ],
              )
            else ...[
              _head(),
              const SizedBox(height: 14),
              SizedBox(width: double.infinity, child: _allButton(context)),
            ],
            const SizedBox(height: 20),
            SizedBox(
              height: 252,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: shown.length + 1,
                separatorBuilder: (_, __) => const SizedBox(width: 14),
                itemBuilder: (context, i) {
                  if (i == shown.length) return _BuildShelfCard();
                  return _CollectionCard(list: shown[i]);
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _head() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text(
          'COMMUNITY SHELVES',
          style: TextStyle(
            fontFamily: 'GeistMono',
            fontSize: 9.5,
            fontWeight: FontWeight.w600,
            letterSpacing: 1.4,
            color: AppColors.accent,
          ),
        ),
        const SizedBox(height: 9),
        const Text(
          'Collections worth borrowing',
          style: TextStyle(
            fontFamily: 'Lufga',
            fontSize: 25,
            height: 1.1,
            fontWeight: FontWeight.w700,
            letterSpacing: -.8,
            color: AppColors.text,
          ),
        ),
        const SizedBox(height: 9),
        ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 620),
          child: const Text(
            'Courses someone else already grouped for a reason — a stack for a '
            'language, a term, a job they were studying toward. Save a shelf '
            'and it follows you.',
            style: TextStyle(fontSize: 12, height: 1.65, color: AppColors.dim),
          ),
        ),
      ],
    );
  }

  Widget _allButton(BuildContext context) {
    return FilledButton.icon(
      onPressed: () => Navigator.pushNamed(context, '/lists'),
      icon: const Icon(LucideIcons.arrowRight, size: 14),
      label: const Text('All collections'),
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.accent,
        foregroundColor: const Color(0xFF161310),
        minimumSize: const Size(0, 42),
        padding: const EdgeInsets.symmetric(horizontal: 18),
        textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w800),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AppRadius.full),
        ),
      ),
    );
  }
}

class _CollectionCard extends StatefulWidget {
  const _CollectionCard({required this.list});
  final CourseCollection list;

  @override
  State<_CollectionCard> createState() => _CollectionCardState();
}

class _CollectionCardState extends State<_CollectionCard> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final l = widget.list;
    final covers = l.covers.take(3).toList();
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: () => Navigator.pushNamed(context, '/lists/${l.id}'),
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          width: 240,
          transform: Matrix4.translationValues(0, _hover ? -3 : 0, 0),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              begin: Alignment.topCenter,
              end: Alignment.bottomCenter,
              colors: [Color(0xFF221F1A), Color(0xFF100F0D)],
            ),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(
              color: _hover ? AppColors.accentLine : AppColors.border,
            ),
            boxShadow: _hover ? AppShadows.e3 : null,
          ),
          clipBehavior: Clip.antiAlias,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SizedBox(
                height: 126,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    Row(
                      children: [
                        for (var i = 0;
                            i < (covers.isEmpty ? 1 : covers.length);
                            i++)
                          Expanded(
                            child: Padding(
                              padding: EdgeInsets.only(
                                  right: i ==
                                          (covers.isEmpty
                                              ? 0
                                              : covers.length - 1)
                                      ? 0
                                      : 2),
                              child: CoverPlate(
                                seed: covers.isEmpty ? l.id : covers[i],
                                imageUrl: covers.isEmpty ? null : covers[i],
                                radius: 0,
                                glyph: '🎓',
                              ),
                            ),
                          ),
                      ],
                    ),
                    Positioned(
                      right: 9,
                      bottom: 9,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 9, vertical: 4),
                        decoration: BoxDecoration(
                          color: const Color(0xCC080706),
                          borderRadius: BorderRadius.circular(999),
                          border: Border.all(color: AppColors.hairline),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Icon(LucideIcons.layers,
                                size: 9, color: AppColors.ink1),
                            const SizedBox(width: 4),
                            Text(
                              '${l.itemCount}',
                              style: const TextStyle(
                                fontFamily: 'GeistMono',
                                fontSize: 10,
                                fontWeight: FontWeight.w600,
                                color: AppColors.ink1,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(15, 12, 15, 13),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.name,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontSize: 13.5,
                          height: 1.32,
                          fontWeight: FontWeight.w700,
                          color: AppColors.text,
                        ),
                      ),
                      if ((l.description ?? '').isNotEmpty) ...[
                        const SizedBox(height: 5),
                        Text(
                          l.description!,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 11.5,
                            height: 1.5,
                            color: AppColors.dim,
                          ),
                        ),
                      ],
                      const Spacer(),
                      Container(
                        padding: const EdgeInsets.only(top: 9),
                        decoration: const BoxDecoration(
                          border: Border(
                            top: BorderSide(color: AppColors.border),
                          ),
                        ),
                        child: Row(
                          children: [
                            Expanded(
                              child: Text(
                                'by ${l.ownerName ?? 'a learner'}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    fontSize: 10, color: AppColors.ink5),
                              ),
                            ),
                            const Icon(LucideIcons.bookmark,
                                size: 10, color: AppColors.ink5),
                            const SizedBox(width: 4),
                            Text(
                              '${l.savesCount}',
                              style: const TextStyle(
                                  fontSize: 10, color: AppColors.ink5),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The dashed invitation tile the web puts after the last shelf.
class _BuildShelfCard extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Material(
      type: MaterialType.transparency,
      child: InkWell(
        onTap: () => Navigator.pushNamed(context, '/lists'),
        borderRadius: BorderRadius.circular(16),
        hoverColor: const Color(0x0AFFFFFF),
        child: Container(
          width: 240,
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            color: const Color(0x05FFFFFF),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: const Color(0x2BFFFFFF)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              const Icon(LucideIcons.plus, size: 18, color: AppColors.accent),
              const SizedBox(height: 10),
              const Text(
                'Build your own shelf',
                style: TextStyle(
                  fontSize: 13.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.text,
                ),
              ),
              const SizedBox(height: 7),
              const Text(
                'Group the courses you keep coming back to, then keep it '
                'private or share it.',
                style:
                    TextStyle(fontSize: 12, height: 1.55, color: AppColors.dim),
              ),
              const SizedBox(height: 10),
              const Text(
                'Start a collection',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: AppColors.accent,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
