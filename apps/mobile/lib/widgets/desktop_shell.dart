import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../features.dart';
import '../models.dart';
import '../theme.dart';

/// The web's `TopNav`, rebuilt for the desktop builds. It is the persistent
/// chrome around every route: wordmark, search, category links and the same
/// right-hand pills (Ask, Browse, Circles, Collections, Premium, Me) the web
/// shows above its 1240px page. The phone header and floating tab bar are for
/// widths below [kDesktopBreakpoint], so the two never appear together.
///
/// The values here are copied from `apps/web/src/app/globals.css` (`.topbar`,
/// `.nav-pill`, `.top-search`) rather than eyeballed, so the desktop app and the
/// site stay one design.
class DesktopTopBar extends StatelessWidget {
  const DesktopTopBar({
    super.key,
    required this.tab,
    required this.user,
    required this.onTab,
    required this.onCircles,
    required this.onPremium,
    required this.onSignIn,
    required this.onDownload,
    required this.onSearch,
    required this.onBrowseType,
    required this.onResources,
    required this.onEthiopian,
    required this.onBooks,
    required this.onNotifications,
    required this.onAdmin,
  });

  final int tab;
  final UserProfile? user;
  final ValueChanged<int> onTab;
  final VoidCallback onCircles, onPremium, onSignIn, onDownload, onResources;
  final VoidCallback onEthiopian, onBooks, onNotifications, onAdmin;
  final ValueChanged<String> onSearch;
  final ValueChanged<String> onBrowseType;

  @override
  Widget build(BuildContext context) {
    // Narrow desktop windows trade the pill labels for icons before the row
    // starts squeezing the search box.
    final width = MediaQuery.sizeOf(context).width;
    final compact = width < 1180;
    final features = FeatureScope.watch(context);
    return Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [Color(0xFF14120F), Color(0xFF0E0D0B)],
        ),
        border: Border(bottom: BorderSide(color: AppColors.border)),
      ),
      padding: const EdgeInsets.fromLTRB(24, 12, 24, 0),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              _Brand(onTap: () => onTab(0)),
              const SizedBox(width: 28),
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 380),
                    child: _DesktopSearch(onSubmitted: onSearch),
                  ),
                ),
              ),
              const SizedBox(width: 10),
              _AlertsPill(onTap: onNotifications),
              const SizedBox(width: 8),
              _IconCircle(
                icon: LucideIcons.sparkles,
                label: 'Ask',
                active: tab == 2,
                accent: true,
                onTap: () => onTab(2),
              ),
              _IconCircle(
                icon: LucideIcons.layoutGrid,
                label: 'Browse',
                active: tab == 1,
                onTap: () => onTab(1),
              ),
              _IconCircle(
                icon: LucideIcons.messageCircle,
                label: 'Circles',
                onTap: onCircles,
              ),
              _IconCircle(
                icon: LucideIcons.bookmark,
                label: 'Collections',
                active: tab == 4,
                onTap: () => onTab(4),
              ),
              const SizedBox(width: 10),
              _NavPill(
                icon: LucideIcons.crown,
                label: 'Premium',
                premium: true,
                compact: compact,
                onTap: onPremium,
              ),
              if (user?.isStaff == true)
                _NavPill(
                  icon: LucideIcons.shield,
                  label: 'Admin',
                  compact: compact,
                  onTap: onAdmin,
                ),
              if (user != null)
                _MePill(user: user!, onTap: () => onTab(5))
              else
                _NavPill(
                  icon: LucideIcons.logIn,
                  label: 'Sign in',
                  me: true,
                  compact: compact,
                  onTap: onSignIn,
                ),
            ],
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              _CategoryLink(
                label: 'All Courses',
                icon: LucideIcons.layoutGrid,
                active: tab == 1,
                onTap: () => onTab(1),
              ),
              _CategoryLink(
                label: 'Mini-courses',
                icon: LucideIcons.zap,
                onTap: () => onBrowseType('mini-course'),
              ),
              _CategoryLink(
                label: 'Resources',
                icon: LucideIcons.fileText,
                onTap: onResources,
              ),
              if (features.canSee('ethiopian'))
                _CategoryLink(
                  label: 'Ethiopian',
                  icon: LucideIcons.graduationCap,
                  onTap: onEthiopian,
                ),
              if (features.canSee('books'))
                _CategoryLink(
                  label: 'Books',
                  icon: LucideIcons.bookOpen,
                  onTap: onBooks,
                ),
              const Spacer(),
              TextButton.icon(
                onPressed: onDownload,
                icon: const Icon(LucideIcons.download, size: 15),
                label: const Text('Download app'),
                style: TextButton.styleFrom(
                  foregroundColor: AppColors.ink4,
                  padding:
                      const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  textStyle: const TextStyle(
                      fontSize: 11.5, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
        ],
      ),
    );
  }
}

/// The web's `Wordmark`: Fraunces, "Sync" in cream and "ourse" in amber italic.
/// One component so the mark cannot drift between the top bar and the footer.
class _Brand extends StatelessWidget {
  const _Brand({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadius.xs),
      child: const Padding(
        padding: EdgeInsets.symmetric(horizontal: 2, vertical: 4),
        child: Text.rich(
          TextSpan(
            style: TextStyle(
              fontFamily: 'Fraunces',
              fontSize: 24,
              fontWeight: FontWeight.w600,
              letterSpacing: -1.4,
              height: 1,
              color: AppColors.text,
            ),
            children: [
              TextSpan(text: 'Sync'),
              TextSpan(
                text: 'ourse',
                style: TextStyle(
                  color: AppColors.accent,
                  fontStyle: FontStyle.italic,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _DesktopSearch extends StatefulWidget {
  const _DesktopSearch({required this.onSubmitted});
  final ValueChanged<String> onSubmitted;

  @override
  State<_DesktopSearch> createState() => _DesktopSearchState();
}

class _DesktopSearchState extends State<_DesktopSearch> {
  final _controller = TextEditingController();
  final _focus = FocusNode();
  bool _focused = false;

  @override
  void initState() {
    super.initState();
    _focus.addListener(() => setState(() => _focused = _focus.hasFocus));
  }

  @override
  void dispose() {
    _focus.dispose();
    _controller.dispose();
    super.dispose();
  }

  void _submit(String value) {
    widget.onSubmitted(value.trim());
    _controller.clear();
  }

  @override
  Widget build(BuildContext context) {
    // Web: 40px tall, 1px hairline, rgba(255,255,255,.05) fill, full radius.
    return AnimatedContainer(
      duration: const Duration(milliseconds: 160),
      height: 40,
      decoration: BoxDecoration(
        color: const Color(0x0DFFFFFF),
        borderRadius: BorderRadius.circular(AppRadius.full),
        border: Border.all(
          color: _focused ? AppColors.accentLine : AppColors.hairline,
        ),
        boxShadow: _focused ? AppShadows.glow : null,
      ),
      child: TextField(
        controller: _controller,
        focusNode: _focus,
        textInputAction: TextInputAction.search,
        onSubmitted: _submit,
        style: const TextStyle(fontSize: 13, color: AppColors.text),
        cursorColor: AppColors.accent,
        decoration: InputDecoration(
          hintText: 'Search everything',
          hintStyle: const TextStyle(fontSize: 13, color: AppColors.ink5),
          prefixIcon:
              const Icon(LucideIcons.search, size: 18, color: AppColors.ink5),
          prefixIconConstraints:
              const BoxConstraints(minWidth: 38, minHeight: 38),
          suffixIcon: _controller.text.isEmpty
              ? null
              : IconButton(
                  icon: const Icon(LucideIcons.x, size: 15),
                  color: AppColors.ink5,
                  onPressed: () => setState(_controller.clear),
                ),
          filled: false,
          isDense: true,
          contentPadding: const EdgeInsets.symmetric(vertical: 10),
          border: InputBorder.none,
          enabledBorder: InputBorder.none,
          focusedBorder: InputBorder.none,
        ),
      ),
    );
  }
}

/// The web's `.nav-pill`: 36px tall, 13px, weight 500, a 5% white fill and a
/// 10% white border. The active page is white text on a slightly stronger fill —
/// not an amber tint, which the web reserves for Premium, Admin and the CTA.
class _NavPill extends StatelessWidget {
  const _NavPill({
    required this.icon,
    required this.label,
    required this.onTap,
    this.me = false,
    this.premium = false,
    this.compact = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool me;
  final bool premium;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final warm = me || premium;
    final foreground = warm ? AppColors.accent : const Color(0xB3FFFFFF);
    final background = premium
        ? const Color(0x1FE8A13A)
        : me
            ? Colors.transparent
            : const Color(0x0DFFFFFF);
    final border = premium
        ? const Color(0x59E8A13A)
        : me
            ? Colors.transparent
            : AppColors.hairline;

    return Tooltip(
      message: label,
      child: Padding(
        padding: const EdgeInsets.only(left: 6),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(AppRadius.full),
            hoverColor: const Color(0x14FFFFFF),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              height: 36,
              padding: EdgeInsets.symmetric(horizontal: compact ? 10 : 14),
              decoration: BoxDecoration(
                color: background,
                borderRadius: BorderRadius.circular(AppRadius.full),
                border: Border.all(color: border),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(icon, size: 16, color: foreground),
                  if (!compact) ...[
                    const SizedBox(width: 6),
                    Text(
                      label,
                      style: TextStyle(
                        fontSize: 13,
                        fontWeight: FontWeight.w500,
                        letterSpacing: -.1,
                        color: foreground,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The web's bell pill: a quiet outline until there is something to read.
class _AlertsPill extends StatelessWidget {
  const _AlertsPill({required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Tooltip(
      message: 'Alerts',
      child: Material(
        type: MaterialType.transparency,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(AppRadius.full),
          hoverColor: const Color(0x14FFFFFF),
          child: Container(
            height: 36,
            padding: const EdgeInsets.symmetric(horizontal: 14),
            decoration: BoxDecoration(
              color: const Color(0x0DFFFFFF),
              borderRadius: BorderRadius.circular(AppRadius.full),
              border: Border.all(color: AppColors.hairline),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(LucideIcons.bell, size: 16, color: Color(0xB3FFFFFF)),
                SizedBox(width: 6),
                Text(
                  'Alerts',
                  style: TextStyle(
                    fontSize: 13,
                    fontWeight: FontWeight.w500,
                    letterSpacing: -.1,
                    color: Color(0xB3FFFFFF),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The four round icon buttons in the web's top bar (Ask, Browse, Circles,
/// Collections). Ask keeps the amber ring that makes it the entry point.
class _IconCircle extends StatelessWidget {
  const _IconCircle({
    required this.icon,
    required this.label,
    required this.onTap,
    this.active = false,
    this.accent = false,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool active;
  final bool accent;

  @override
  Widget build(BuildContext context) {
    final warm = accent || active;
    return Tooltip(
      message: label,
      child: Padding(
        padding: const EdgeInsets.only(left: 6),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            customBorder: const CircleBorder(),
            hoverColor: const Color(0x14FFFFFF),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 140),
              width: 36,
              height: 36,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color:
                    active ? const Color(0x17FFFFFF) : const Color(0x0DFFFFFF),
                border: Border.all(
                  color: accent
                      ? AppColors.accentLine
                      : active
                          ? const Color(0x24FFFFFF)
                          : AppColors.hairline,
                ),
              ),
              child: Icon(
                icon,
                size: 17,
                color: warm ? AppColors.accent : const Color(0xB3FFFFFF),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The signed-in `Me` pill: a 24px avatar ringed in amber, the name and a
/// chevron, exactly as the web renders it.
class _MePill extends StatelessWidget {
  const _MePill({required this.user, required this.onTap});
  final UserProfile user;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final initial = user.name.trim().isEmpty
        ? '?'
        : user.name.trim().substring(0, 1).toUpperCase();
    return Tooltip(
      message: 'Your profile',
      child: Padding(
        padding: const EdgeInsets.only(left: 6),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            onTap: onTap,
            borderRadius: BorderRadius.circular(AppRadius.full),
            hoverColor: const Color(0x14FFFFFF),
            child: Container(
              height: 36,
              padding: const EdgeInsets.fromLTRB(4, 4, 10, 4),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(AppRadius.full),
                border: Border.all(color: Colors.transparent),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 26,
                    height: 26,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      color: const Color(0x14FFFFFF),
                      border:
                          Border.all(color: AppColors.accentLine, width: 1.5),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: (user.avatarUrl ?? '').isEmpty
                        ? Center(
                            child: Text(
                              initial,
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                                color: AppColors.accent,
                              ),
                            ),
                          )
                        : Image.network(
                            user.avatarUrl!,
                            fit: BoxFit.cover,
                            errorBuilder: (_, __, ___) => Center(
                              child: Text(
                                initial,
                                style: const TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: AppColors.accent,
                                ),
                              ),
                            ),
                          ),
                  ),
                  const SizedBox(width: 7),
                  const Text(
                    'Me',
                    style: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w500,
                      color: AppColors.accent,
                    ),
                  ),
                  const SizedBox(width: 2),
                  const Icon(LucideIcons.chevronDown,
                      size: 15, color: AppColors.accent),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _CategoryLink extends StatelessWidget {
  const _CategoryLink({
    required this.label,
    required this.icon,
    required this.onTap,
    this.active = false,
  });

  final String label;
  final IconData icon;
  final VoidCallback onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final color = active ? AppColors.text : AppColors.ink4;
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadius.full),
      hoverColor: const Color(0x0FFFFFFF),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 15, color: active ? AppColors.accent : color),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(
                fontSize: 11.5,
                fontWeight: active ? FontWeight.w600 : FontWeight.w500,
                letterSpacing: .1,
                color: color,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The web footer is desktop-only. Inside the app it is a slim docked strip:
/// content scrolls above it, and the two groups the web shows — where to get
/// the app and the legal/support links — stay one click away.
class DesktopFooter extends StatelessWidget {
  const DesktopFooter({
    super.key,
    required this.onDownload,
    required this.onOpenWeb,
    required this.onLegal,
  });

  final VoidCallback onDownload, onOpenWeb;
  final ValueChanged<String> onLegal;

  @override
  Widget build(BuildContext context) {
    // The web footer only disappears below 760px, so every desktop width keeps
    // the links. Narrow windows drop the tagline first rather than clipping the
    // legal links.
    final width = MediaQuery.sizeOf(context).width;
    final showTagline = width >= 1100;
    final narrow = width < 1000;
    return Container(
      height: 46,
      padding: const EdgeInsets.symmetric(horizontal: 24),
      decoration: const BoxDecoration(
        color: Color(0xFF0C0B0A),
        border: Border(top: BorderSide(color: AppColors.border)),
      ),
      child: Row(
        children: [
          if (showTagline) ...[
            const Text(
              'Practical skills for people who build.',
              style: TextStyle(fontSize: 11, color: AppColors.ink5),
            ),
            const Spacer(),
          ] else
            const Spacer(),
          _FooterLink(label: 'Download', onTap: onDownload, compact: narrow),
          _FooterLink(label: 'Web app', onTap: onOpenWeb, compact: narrow),
          _FooterLink(
              label: 'Terms', onTap: () => onLegal('terms'), compact: narrow),
          _FooterLink(
              label: 'Privacy',
              onTap: () => onLegal('privacy'),
              compact: narrow),
          _FooterLink(
              label: 'Refunds',
              onTap: () => onLegal('refund'),
              compact: narrow),
          if (!narrow) ...[
            const SizedBox(width: 10),
            Container(
              width: 3,
              height: 3,
              decoration: const BoxDecoration(
                color: AppColors.ink5,
                shape: BoxShape.circle,
              ),
            ),
            const SizedBox(width: 10),
            const Text(
              'Syncourse',
              style: TextStyle(
                fontFamily: 'Fraunces',
                fontSize: 12,
                fontWeight: FontWeight.w600,
                letterSpacing: -.4,
                color: AppColors.ink4,
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _FooterLink extends StatelessWidget {
  const _FooterLink({
    required this.label,
    required this.onTap,
    this.compact = false,
  });
  final String label;
  final VoidCallback onTap;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(AppRadius.full),
      hoverColor: const Color(0x0FFFFFFF),
      child: Padding(
        padding: EdgeInsets.symmetric(horizontal: compact ? 6 : 9, vertical: 6),
        child: Text(
          label,
          style: const TextStyle(
              fontSize: 11, fontWeight: FontWeight.w500, color: AppColors.ink4),
        ),
      ),
    );
  }
}
