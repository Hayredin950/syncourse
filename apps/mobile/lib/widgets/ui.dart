import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../models.dart';
import '../recent_courses.dart';
import '../notifications.dart';
import '../theme.dart';

/// The phone header from the web's `MobileHeader`: the wordmark (or a page
/// title), then Ask, Search, Download and Me. Pushed screens get a back arrow
/// in front of the title so the floating tab bar never has to do double duty.
class SyncourseHeader extends StatelessWidget {
  const SyncourseHeader({
    super.key,
    this.title,
    this.showBack = false,
    this.showActions = true,
  });

  final String? title;
  final bool showBack;
  final bool showActions;

  @override
  Widget build(BuildContext context) {
    // The desktop shell has its own persistent top bar. A tab page therefore
    // hides the phone header at desktop widths; pushed pages keep theirs so the
    // back affordance and page title do not disappear.
    if (!showBack && MediaQuery.sizeOf(context).width >= kDesktopBreakpoint) {
      return const SizedBox.shrink();
    }
    final label = title ?? 'Syncourse';
    final isBrand = title == null || title == 'Syncourse';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 10, 8, 18),
      child: Row(
        children: [
          if (showBack)
            IconButton(
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
              icon: const Icon(LucideIcons.chevronLeft,
                  size: 17, color: AppColors.ink2),
              onPressed: () => Navigator.maybePop(context),
            ),
          Expanded(
            child: GestureDetector(
              onTap: isBrand
                  ? () => Navigator.popUntil(context, (r) => r.isFirst)
                  : null,
              behavior: HitTestBehavior.opaque,
              child: isBrand
                  ? RichText(
                      text: const TextSpan(
                        style: TextStyle(
                          fontSize: 24,
                          fontWeight: FontWeight.w900,
                          letterSpacing: -1.2,
                          color: AppColors.text,
                        ),
                        children: [
                          TextSpan(text: 'Sync'),
                          TextSpan(
                              text: 'ourse',
                              style: TextStyle(color: AppColors.accent)),
                        ],
                      ),
                    )
                  : Text(
                      label,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 23,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.7,
                        color: AppColors.text,
                      ),
                    ),
            ),
          ),
          if (showActions) ...[
            AnimatedBuilder(
              animation: NotificationsController.instance,
              builder: (context, _) {
                final unread = NotificationsController.instance.unread;
                return _HeaderIcon(
                  icon: LucideIcons.bell,
                  label: unread > 0
                      ? '$unread unread notification${unread == 1 ? '' : 's'}'
                      : 'Notifications',
                  badge: unread,
                  onTap: () => Navigator.pushNamed(context, '/notifications'),
                );
              },
            ),
            _HeaderIcon(
              icon: LucideIcons.sparkles,
              label: 'Ask the study assistant',
              onTap: () => Navigator.pushNamed(context, '/ask'),
            ),
            _HeaderIcon(
              icon: LucideIcons.search,
              label: 'Search',
              onTap: () => Navigator.pushNamed(context, '/search'),
            ),
            _HeaderIcon(
              icon: LucideIcons.smartphone,
              label: 'Download the app',
              onTap: () => Navigator.pushNamed(context, '/download'),
            ),
            _HeaderIcon(
              icon: LucideIcons.circleUserRound,
              label: 'Your profile',
              onTap: () => Navigator.pushNamed(context, '/me'),
            ),
          ],
        ],
      ),
    );
  }
}

class _HeaderIcon extends StatelessWidget {
  const _HeaderIcon({
    required this.icon,
    required this.label,
    required this.onTap,
    this.badge = 0,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final int badge;

  @override
  Widget build(BuildContext context) {
    final iconWidget = Icon(icon);
    return IconButton(
      tooltip: label,
      iconSize: 20,
      color: AppColors.ink3,
      splashRadius: 22,
      onPressed: onTap,
      icon: badge > 0
          ? Stack(
              clipBehavior: Clip.none,
              children: [
                iconWidget,
                Positioned(
                  right: -6,
                  top: -5,
                  child: Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
                    constraints: const BoxConstraints(minWidth: 14),
                    decoration: BoxDecoration(
                      color: AppColors.accent,
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      badge > 99 ? '99+' : '$badge',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 8.5,
                        height: 1.25,
                        fontWeight: FontWeight.w800,
                        color: Colors.white,
                      ),
                    ),
                  ),
                ),
              ],
            )
          : iconWidget,
    );
  }
}

/// A section head with the web's small chevron: title, optional subtitle and a
/// "See all" affordance on the right.
class SectionHead extends StatelessWidget {
  const SectionHead({
    super.key,
    required this.title,
    this.subtitle,
    this.onSeeAll,
    this.trailing,
    this.padding = const EdgeInsets.fromLTRB(16, 30, 16, 12),
  });

  final String title;
  final String? subtitle;
  final VoidCallback? onSeeAll;
  final Widget? trailing;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: padding,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                GestureDetector(
                  onTap: onSeeAll,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Flexible(
                        child: Text(
                          title,
                          style: const TextStyle(
                            fontFamily: 'Lufga',
                            fontSize: 22,
                            height: 1.2,
                            fontWeight: FontWeight.w600,
                            letterSpacing: -0.9,
                            color: AppColors.text,
                          ),
                        ),
                      ),
                      if (onSeeAll != null)
                        const Icon(LucideIcons.chevronRight,
                            size: 21, color: AppColors.ink4),
                    ],
                  ),
                ),
                if (subtitle != null) ...[
                  const SizedBox(height: 5),
                  Text(
                    subtitle!,
                    style: const TextStyle(
                        fontSize: 12.5, height: 1.5, color: AppColors.ink5),
                  ),
                ],
              ],
            ),
          ),
          if (trailing != null) ...[
            const SizedBox(width: 10),
            trailing!,
          ] else if (onSeeAll != null)
            TextButton(
              onPressed: onSeeAll,
              style: TextButton.styleFrom(
                foregroundColor: AppColors.ink4,
                padding:
                    const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                minimumSize: const Size(0, 30),
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                overlayColor: AppColors.surfaceHover,
                shape: const StadiumBorder(),
              ),
              child: const Text('See all',
                  style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: AppColors.ink4)),
            ),
        ],
      ),
    );
  }
}

/// The warm branded plate behind every cover. A real image lies over it, so a
/// slow or blocked thumbnail never leaves a hole in the rail.
class CoverPlate extends StatelessWidget {
  const CoverPlate({
    super.key,
    required this.seed,
    required this.imageUrl,
    this.width,
    this.height,
    this.radius = 10,
    this.glyph = '🎓',
    this.fit = BoxFit.cover,
  });

  final String seed;
  final String? imageUrl;
  final double? width;
  final double? height;
  final double radius;
  final String glyph;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final hue = hueFromString(seed);
    final colorA = HSLColor.fromAHSL(1, hue.toDouble(), 0.42, 0.18).toColor();
    final colorB =
        HSLColor.fromAHSL(1, ((hue + 55) % 360).toDouble(), 0.50, 0.09)
            .toColor();
    return ClipRRect(
      borderRadius: BorderRadius.circular(radius),
      child: SizedBox(
        width: width,
        height: height,
        child: Stack(
          fit: StackFit.expand,
          children: [
            DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [colorA, colorB],
                ),
              ),
              child: Center(
                child: Text(glyph, style: const TextStyle(fontSize: 30)),
              ),
            ),
            if (imageUrl != null && imageUrl!.isNotEmpty)
              Image.network(
                imageUrl!,
                fit: fit,
                errorBuilder: (_, __, ___) => const SizedBox.shrink(),
                loadingBuilder: (context, child, progress) =>
                    progress == null ? child : const SizedBox.shrink(),
              ),
          ],
        ),
      ),
    );
  }
}

/// Poster card used by every horizontal rail. This is the web's `.course-card`:
/// a 0.73-ratio cover with a hairline edge and a light-to-dark wash, a 4px lift
/// and a slow image scale on hover, then a 12px two-line title and 10px meta.
class CoursePoster extends StatefulWidget {
  const CoursePoster({
    super.key,
    required this.course,
    this.width = 142,
    this.showRank = false,
    this.rankOverride,
  });

  final CourseSummary course;
  final double width;
  final bool showRank;
  final int? rankOverride;

  @override
  State<CoursePoster> createState() => _CoursePosterState();
}

class _CoursePosterState extends State<CoursePoster> {
  bool _hover = false;

  @override
  Widget build(BuildContext context) {
    final course = widget.course;
    final glyph = course.isMini ? '⚡' : '🎓';
    final facts = [
      if (course.level.isNotEmpty && course.level != 'All Levels') course.level,
      if (course.durationText.isNotEmpty) course.durationText,
    ].join(' · ');
    return MouseRegion(
      cursor: SystemMouseCursors.click,
      onEnter: (_) => setState(() => _hover = true),
      onExit: (_) => setState(() => _hover = false),
      child: GestureDetector(
        onTap: () {
          RecentCourses.remember(course);
          Navigator.pushNamed(context, '/courses/${course.slug}');
        },
        child: SizedBox(
          width: widget.width,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                curve: Curves.easeOut,
                height: widget.width / .73,
                transform: Matrix4.translationValues(0, _hover ? -4 : 0, 0),
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                  border: Border.all(
                    color:
                        _hover ? const Color(0x26FFFFFF) : AppColors.hairline,
                  ),
                  boxShadow: _hover ? AppShadows.e3 : AppShadows.e1,
                ),
                clipBehavior: Clip.antiAlias,
                child: AspectRatio(
                  aspectRatio: .73,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      AnimatedScale(
                        scale: _hover ? 1.055 : 1,
                        duration: const Duration(milliseconds: 340),
                        curve: Curves.easeOutCubic,
                        child: CoverPlate(
                          seed: course.slug,
                          imageUrl: course.thumbnailUrl,
                          radius: 0,
                          glyph: glyph,
                        ),
                      ),
                      // The web's `.cover:after`.
                      const DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: LinearGradient(
                            begin: Alignment.topCenter,
                            end: Alignment.bottomCenter,
                            colors: [
                              Color(0x24FFFFFF),
                              Color(0x00000000),
                              Color(0x80000000),
                            ],
                            stops: [0, .25, 1],
                          ),
                        ),
                      ),
                      if (course.isPremium) const _PremiumRibbon(),
                      // The Premium ribbon owns the top-left corner, so a
                      // premium card badges from the free bottom-right instead.
                      if (course.isNew)
                        Positioned(
                          left: course.isPremium ? null : 0,
                          top: course.isPremium ? null : 0,
                          right: course.isPremium ? 8 : null,
                          bottom: course.isPremium ? 8 : null,
                          child: course.isPremium
                              ? const _NewBadge()
                              : const _NewRibbon(),
                        ),
                      if (widget.showRank &&
                          (widget.rankOverride ?? course.rank) != null)
                        Positioned(
                          left: 2,
                          bottom: 0,
                          child: Text(
                            '${widget.rankOverride ?? course.rank}',
                            style: TextStyle(
                              fontFamily: 'Lufga',
                              fontSize: 84,
                              height: 1,
                              fontWeight: FontWeight.w700,
                              foreground: Paint()
                                ..style = PaintingStyle.stroke
                                ..strokeWidth = 2
                                ..color = const Color(0xB3E8A13A),
                              shadows: const [
                                Shadow(blurRadius: 14, color: Colors.black87),
                              ],
                            ),
                          ),
                        ),
                      // The web's hover quick-actions: save, download, preview.
                      Positioned(
                        top: 8,
                        right: 8,
                        child: AnimatedOpacity(
                          opacity: _hover ? 1 : 0,
                          duration: const Duration(milliseconds: 150),
                          child: Row(
                            children: [
                              _QuickAction(
                                icon: LucideIcons.bookmark,
                                label: 'Save',
                                onTap: () => Navigator.pushNamed(
                                    context, '/courses/${course.slug}'),
                              ),
                              const SizedBox(width: 5),
                              _QuickAction(
                                icon: LucideIcons.download,
                                label: 'Download',
                                onTap: () => Navigator.pushNamed(
                                    context, '/courses/${course.slug}'),
                              ),
                              const SizedBox(width: 5),
                              _QuickAction(
                                icon: LucideIcons.eye,
                                label: 'Preview',
                                onTap: () => Navigator.pushNamed(
                                    context, '/courses/${course.slug}'),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 9),
              ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 30),
                child: Text(
                  course.title,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 12,
                    height: 1.25,
                    fontWeight: FontWeight.w700,
                    color: AppColors.text,
                  ),
                ),
              ),
              const SizedBox(height: 4),
              // The web's one-line meta: star + score, then level and runtime.
              // "All Levels" is the default and says nothing, so it is dropped.
              Row(
                children: [
                  if (course.ratingCount > 0) ...[
                    const Icon(LucideIcons.star,
                        size: 11, color: AppColors.accent),
                    const SizedBox(width: 3),
                    Text(
                      course.ratingAvg.toStringAsFixed(1),
                      style: const TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w600,
                        color: AppColors.accent,
                      ),
                    ),
                    if (facts.isNotEmpty) const SizedBox(width: 7),
                  ],
                  if (facts.isNotEmpty)
                    Flexible(
                      child: Text(
                        facts,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            fontSize: 10, color: AppColors.ink5),
                      ),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A 26px glass circle over a poster — the web's hover quick-actions.
class _QuickAction extends StatelessWidget {
  const _QuickAction({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: label,
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          width: 26,
          height: 26,
          decoration: BoxDecoration(
            color: const Color(0xB3000000),
            shape: BoxShape.circle,
            border: Border.all(color: AppColors.hairline),
          ),
          child: Icon(icon, size: 13, color: Colors.white),
        ),
      ),
    );
  }
}

/// The web's diagonal premium corner: an amber ribbon across the top-left of the
/// poster, with a crown. It is the loudest thing on a card, which is the point.
class _PremiumRibbon extends StatelessWidget {
  const _PremiumRibbon();

  @override
  Widget build(BuildContext context) {
    return Positioned(
      left: -34,
      top: 14,
      child: Transform.rotate(
        angle: -0.7853981634, // -45°
        child: Container(
          width: 120,
          padding: const EdgeInsets.symmetric(vertical: 3),
          decoration: const BoxDecoration(
            gradient: LinearGradient(
              colors: [Color(0xFFB45309), Color(0xFFF59E0B), Color(0xFFEAB308)],
            ),
            border: Border.symmetric(
              horizontal: BorderSide(color: Color(0x99FCD34D)),
            ),
          ),
          child: const Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(Icons.workspace_premium, size: 9, color: Color(0xFF451A03)),
              SizedBox(width: 3),
              Text(
                'PREMIUM',
                style: TextStyle(
                  fontSize: 8,
                  height: 1.1,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.1,
                  color: Color(0xFF451A03),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// The web's diagonal `NewRibbon`: a glossy blue→violet band cutting across
/// the top-left corner, white mono type, a rocket and a soft glow. It is only
/// used where the corner is free; a Premium cover keeps the compact pill
/// because the Premium ribbon already owns that corner.
class _NewRibbon extends StatelessWidget {
  const _NewRibbon();

  @override
  Widget build(BuildContext context) {
    return IgnorePointer(
      child: SizedBox(
        width: 88,
        height: 88,
        child: ClipRect(
          child: Stack(
            clipBehavior: Clip.hardEdge,
            children: [
              Positioned(
                left: -50,
                top: 15,
                width: 170,
                child: Transform.rotate(
                  angle: -math.pi / 4,
                  child: Container(
                    decoration: const BoxDecoration(
                      gradient: LinearGradient(
                        colors: [
                          Color(0xFF1D4ED8),
                          Color(0xFF4F46E5),
                          Color(0xFF7C3AED),
                          Color(0xFF3B0A8F),
                        ],
                        stops: [0, .42, .7, 1],
                      ),
                      border: Border(
                        top: BorderSide(color: Color(0x8CFFFFFF)),
                        bottom: BorderSide(color: Color(0x38FFFFFF)),
                      ),
                      boxShadow: [
                        BoxShadow(color: Color(0xB36366F1), blurRadius: 16),
                        BoxShadow(
                          color: Color(0x80000000),
                          blurRadius: 12,
                          offset: Offset(0, 5),
                        ),
                      ],
                    ),
                    child: Stack(
                      children: [
                        // The web layers a white gloss over the gradient, under
                        // the type; the same order keeps the letters crisp.
                        Positioned.fill(
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: [
                                  Color(0x61FFFFFF),
                                  Color(0x0FFFFFFF),
                                  Color(0x00FFFFFF),
                                ],
                                stops: [0, .45, 1],
                              ),
                            ),
                          ),
                        ),
                        const Padding(
                          padding: EdgeInsets.symmetric(vertical: 5),
                          child: Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              Icon(LucideIcons.rocket,
                                  size: 11, color: Colors.white),
                              SizedBox(width: 5),
                              Text(
                                'NEW',
                                style: TextStyle(
                                  fontFamily: 'GeistMono',
                                  fontSize: 10,
                                  height: 1.2,
                                  fontWeight: FontWeight.w900,
                                  letterSpacing: 1.2,
                                  color: Colors.white,
                                  shadows: [
                                    Shadow(
                                        color: Color(0x99000000),
                                        blurRadius: 3),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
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

/// The web's NEW mark: electric blue into deep violet, white type and a
/// rocket, with a soft glow so it is not missed on a busy cover.
class _NewBadge extends StatelessWidget {
  const _NewBadge();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [Color(0xFF1D4ED8), Color(0xFF4F46E5), Color(0xFF3B0A8F)],
          stops: [0, .55, 1],
        ),
        borderRadius: BorderRadius.circular(AppRadius.full),
        border: const Border(
          top: BorderSide(color: Color(0x8CFFFFFF)),
        ),
        boxShadow: const [
          BoxShadow(
            color: Color(0x996366F1),
            blurRadius: 10,
            offset: Offset(0, 2),
          ),
        ],
      ),
      child: const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(LucideIcons.rocket, size: 9, color: Colors.white),
          SizedBox(width: 4),
          Text(
            'NEW',
            style: TextStyle(
              fontFamily: 'GeistMono',
              fontSize: 9,
              height: 1.1,
              fontWeight: FontWeight.w800,
              letterSpacing: .6,
              color: Colors.white,
              shadows: [Shadow(color: Color(0x8C000000), blurRadius: 2)],
            ),
          ),
        ],
      ),
    );
  }
}

/// The compact landscape row from Browse and Search.
class CourseRowTile extends StatelessWidget {
  const CourseRowTile(
      {super.key, required this.course, this.showChevron = true, this.onTap});

  final CourseSummary course;
  final bool showChevron;

  /// Overrides the default "open the course" tap, so search can record the
  /// click before navigating.
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap ??
          () => Navigator.pushNamed(context, '/courses/${course.slug}'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 11),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.center,
          children: [
            CoverPlate(
              seed: course.slug,
              imageUrl: course.thumbnailUrl,
              width: 74,
              height: 52,
              radius: 8,
              glyph: course.isMini ? '⚡' : '🎓',
            ),
            const SizedBox(width: 13),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    course.title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontSize: 14.5,
                      height: 1.25,
                      fontWeight: FontWeight.w700,
                      color: AppColors.ink1,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    [course.level, course.durationText]
                        .where((e) => e.isNotEmpty)
                        .join(' · '),
                    style:
                        const TextStyle(fontSize: 11.5, color: AppColors.dim),
                  ),
                  if (course.ratingCount > 0) ...[
                    const SizedBox(height: 3),
                    Row(
                      children: [
                        const Icon(Icons.star,
                            size: 12, color: AppColors.accent),
                        const SizedBox(width: 3),
                        Text(
                          '${course.ratingAvg.toStringAsFixed(1)} (${course.ratingCount})',
                          style: const TextStyle(
                              fontSize: 11.5, color: AppColors.ink4),
                        ),
                      ],
                    ),
                  ],
                ],
              ),
            ),
            if (showChevron)
              const Icon(LucideIcons.chevronRight,
                  color: AppColors.dim, size: 20),
          ],
        ),
      ),
    );
  }
}

class ResourceTile extends StatelessWidget {
  const ResourceTile({super.key, required this.resource});

  final ResourceSummary resource;

  static String _glyph(String type) {
    switch (type) {
      case 'roadmap':
        return '🗺️';
      case 'book':
        return '📚';
      case 'notes':
      case 'lecture-notes':
        return '📓';
      case 'slides':
        return '📊';
      case 'test':
      case 'mid':
      case 'exam':
        return '📜';
      case 'cheat-sheet':
        return '📄';
      default:
        return '📝';
    }
  }

  static String _compact(int n) {
    if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(1)}m';
    if (n >= 1000) return '${(n / 1000).toStringAsFixed(1)}k';
    return '$n';
  }

  @override
  Widget build(BuildContext context) {
    final category = resource.categoryName;
    return InkWell(
      onTap: () => Navigator.pushNamed(context, '/resources/${resource.slug}'),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        clipBehavior: Clip.antiAlias,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Stack(
              children: [
                CoverPlate(
                  seed: resource.slug,
                  imageUrl: resource.coverUrl,
                  width: double.infinity,
                  height: 92,
                  radius: 0,
                  glyph: _glyph(resource.type),
                ),
                Positioned(
                  left: 8,
                  top: 8,
                  child: _Badge(text: resource.typeLabel, tone: Colors.black54),
                ),
                if (resource.isPremium)
                  const Positioned(
                    right: 8,
                    top: 8,
                    child: _Badge(text: 'Premium', tone: AppColors.accent),
                  ),
                if (resource.isNew)
                  const Positioned(
                    left: 8,
                    bottom: 8,
                    child: _NewBadge(),
                  ),
              ],
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(11, 9, 11, 10),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      resource.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12.5,
                        height: 1.25,
                        fontWeight: FontWeight.w700,
                        color: AppColors.ink1,
                      ),
                    ),
                    if (resource.summary?.trim().isNotEmpty == true) ...[
                      const SizedBox(height: 3),
                      Expanded(
                        child: Text(
                          resource.summary!.trim(),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 10.5,
                            height: 1.35,
                            color: AppColors.dim,
                          ),
                        ),
                      ),
                    ] else
                      const Spacer(),
                    const SizedBox(height: 5),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            category.isEmpty
                                ? 'Uncategorised'
                                : '${(resource.category?['icon'] as String?)?.isNotEmpty == true ? '${resource.category!['icon']} ' : ''}$category',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 10,
                              fontWeight: FontWeight.w600,
                              color: AppColors.ink5,
                            ),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            _TileStat(
                              icon: Icons.schedule,
                              text: '${resource.readMinutes}m',
                            ),
                            if (resource.mediaCount > 0) ...[
                              const SizedBox(width: 5),
                              _TileStat(
                                icon: Icons.attach_file,
                                text: '${resource.mediaCount}',
                              ),
                            ],
                            const SizedBox(width: 5),
                            _TileStat(
                              icon: Icons.visibility_outlined,
                              text: _compact(resource.viewCount),
                            ),
                          ],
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

class _TileStat extends StatelessWidget {
  const _TileStat({required this.icon, required this.text});
  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 10, color: AppColors.dim),
        const SizedBox(width: 2),
        Text(
          text,
          style: const TextStyle(fontSize: 9.5, color: AppColors.dim),
        ),
      ],
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({required this.text, required this.tone});
  final String text;
  final Color tone;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2.5),
      decoration: BoxDecoration(
        color: tone.withValues(alpha: 0.9),
        borderRadius: BorderRadius.circular(5),
      ),
      child: Text(
        text,
        style: const TextStyle(
          fontSize: 8.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.3,
          color: Colors.white,
        ),
      ),
    );
  }
}

/// The pill tab strip used above filters and search results.
class PillTabs extends StatelessWidget {
  const PillTabs({
    super.key,
    required this.items,
    required this.value,
    required this.onChanged,
    this.scrollable = true,
  });

  final List<({String value, String label})> items;
  final String value;
  final ValueChanged<String> onChanged;
  final bool scrollable;

  @override
  Widget build(BuildContext context) {
    final row = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (final item in items)
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: GestureDetector(
              onTap: () => onChanged(item.value),
              child: Container(
                padding:
                    const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
                decoration: BoxDecoration(
                  color: item.value == value
                      ? AppColors.accentSoft
                      : AppColors.surfaceSunk,
                  borderRadius: BorderRadius.circular(999),
                  border: Border.all(
                    color: item.value == value
                        ? AppColors.accent.withValues(alpha: 0.5)
                        : AppColors.border,
                  ),
                ),
                child: Text(
                  item.label,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color:
                        item.value == value ? AppColors.accent : AppColors.ink4,
                  ),
                ),
              ),
            ),
          ),
      ],
    );
    return scrollable
        ? SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: row,
          )
        : row;
  }
}

/// Amber label above a number, the small building block of Me's panels.
class StatTile extends StatelessWidget {
  const StatTile({
    super.key,
    required this.icon,
    required this.value,
    required this.label,
    this.onTap,
  });

  final IconData icon;
  final String value;
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 8),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 19, color: AppColors.accent),
            const SizedBox(height: 6),
            Text(
              value,
              style: const TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.w800,
                  color: AppColors.text),
            ),
            const SizedBox(height: 2),
            Text(
              label,
              textAlign: TextAlign.center,
              style: const TextStyle(
                  fontSize: 9.5, letterSpacing: 0.4, color: AppColors.dim),
            ),
          ],
        ),
      ),
    );
  }
}

/// The empty/error state shape shared by every screen.
class StatusView extends StatelessWidget {
  const StatusView({
    super.key,
    required this.icon,
    required this.title,
    this.message,
    this.actionLabel,
    this.onAction,
    this.compose = false,
  });

  final IconData icon;
  final String title;
  final String? message;
  final String? actionLabel;
  final VoidCallback? onAction;
  final bool compose;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 34, vertical: 30),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 46, color: AppColors.ink5),
            const SizedBox(height: 14),
            Text(
              title,
              textAlign: TextAlign.center,
              style: const TextStyle(
                  fontSize: 15.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.ink1),
            ),
            if (message != null) ...[
              const SizedBox(height: 6),
              Text(
                message!,
                textAlign: TextAlign.center,
                style: const TextStyle(
                    fontSize: 12.5, height: 1.5, color: AppColors.dim),
              ),
            ],
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: 16),
              FilledButton(onPressed: onAction, child: Text(actionLabel!)),
            ],
          ],
        ),
      ),
    );
  }
}

class LoadError extends StatelessWidget {
  const LoadError({super.key, required this.message, this.onRetry});

  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return StatusView(
      icon: Icons.cloud_off_outlined,
      title: 'We couldn\'t load this',
      message: message,
      actionLabel: onRetry == null ? null : 'Try again',
      onAction: onRetry,
    );
  }
}

class DividerLine extends StatelessWidget {
  const DividerLine({super.key, this.indent = 16, this.endIndent = 16});
  final double indent, endIndent;

  @override
  Widget build(BuildContext context) => Divider(
        height: 1,
        thickness: 1,
        indent: indent,
        endIndent: endIndent,
        color: AppColors.border,
      );
}

/// Courses and Resources, the two halves of the phone's one Browse tab.
///
/// The desktop top bar lists both as separate destinations, but a phone spends
/// one bottom-bar slot on "the catalogue"; this strip is how you reach the
/// other half. It mirrors `apps/web/src/components/BrowseTabs.tsx`.
class BrowseTabs extends StatelessWidget {
  const BrowseTabs({
    super.key,
    required this.active,
    this.onCourses,
    this.onResources,
  });

  /// `courses` or `resources` — whichever page is on screen.
  final String active;
  final VoidCallback? onCourses;
  final VoidCallback? onResources;

  @override
  Widget build(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 16),
      padding: const EdgeInsets.all(4),
      decoration: BoxDecoration(
        color: AppColors.surfaceSunk,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Expanded(
            child: _tab(
              label: 'Courses',
              icon: Icons.menu_book_outlined,
              on: active == 'courses',
              onTap: onCourses,
            ),
          ),
          Expanded(
            child: _tab(
              label: 'Resources',
              icon: Icons.description_outlined,
              on: active == 'resources',
              onTap: onResources,
            ),
          ),
        ],
      ),
    );
  }

  Widget _tab({
    required String label,
    required IconData icon,
    required bool on,
    required VoidCallback? onTap,
  }) {
    final color = on ? AppColors.accent : AppColors.dim;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 8),
        decoration: BoxDecoration(
          color: on ? AppColors.surface : Colors.transparent,
          borderRadius: BorderRadius.circular(9),
          border: on ? Border.all(color: AppColors.border) : null,
        ),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(icon, size: 14, color: color),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: on ? FontWeight.w700 : FontWeight.w600,
                color: on ? AppColors.ink1 : AppColors.dim,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
