import 'package:flutter/material.dart';

import '../api.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// `/u/<handle>` — the reader-facing half of the privacy switches on Me.
///
/// The API omits a section the owner marked private, so this screen never has
/// to decide who may see what. A missing section becomes a short "kept
/// private" line rather than an empty shelf that looks like a failed load.
class PublicProfileScreen extends StatefulWidget {
  const PublicProfileScreen({super.key, required this.username});

  final String username;

  @override
  State<PublicProfileScreen> createState() => _PublicProfileScreenState();
}

class _PublicProfileScreenState extends State<PublicProfileScreen> {
  Map<String, dynamic>? _profile;
  bool _loading = true;
  bool _failed = false;
  bool _following = false;
  int _followers = 0;
  bool _followBusy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final p = await Api.publicProfile(widget.username);
      if (!mounted) return;
      setState(() {
        _profile = p;
        _following = p['following'] == true;
        _followers =
            ((p['counts'] as Map?)?['followers'] as num?)?.toInt() ?? 0;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  Future<void> _toggleFollow() async {
    final p = _profile;
    if (p == null) return;
    if (await Api.loadToken() == null) {
      if (!mounted) return;
      await Navigator.pushNamed(context, '/auth');
      if (!mounted || await Api.loadToken() == null) return;
    }
    setState(() => _followBusy = true);
    try {
      final following = await Api.toggleFollow(p['id'] as String);
      if (!mounted) return;
      setState(() {
        _following = following;
        _followers = (_followers + (following ? 1 : -1)).clamp(0, 1 << 30);
      });
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted) setState(() => _followBusy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: SafeArea(
          bottom: false,
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    }
    final p = _profile;
    if (_failed || p == null) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              const SyncourseHeader(title: 'Reader', showBack: true),
              Expanded(
                child: StatusView(
                  icon: Icons.person_off_outlined,
                  title: 'We can’t find that reader',
                  message:
                      'The handle may have changed, or the profile may no longer be public.',
                  actionLabel: 'Back to the community',
                  onAction: () =>
                      Navigator.pushReplacementNamed(context, '/circles'),
                ),
              ),
            ],
          ),
        ),
      );
    }

    final study = (p['study'] as Map?) ?? const {};
    final counts = (p['counts'] as Map?) ?? const {};
    final sections = (p['sections'] as Map?) ?? const {};
    final name = p['name'] as String? ?? 'Reader';
    final username = p['username'] as String? ?? widget.username;
    final avatarUrl = p['avatarUrl'] as String?;
    final isSelf = p['isSelf'] == true;
    final followingCount = (counts['following'] as num?)?.toInt() ?? 0;
    final memberSince = DateTime.tryParse(p['memberSince'] as String? ?? '');
    final studyBits = [
      study['university'],
      study['department'],
      if ((study['yearOfStudy'] as num?) != null)
        'Year ${study['yearOfStudy']}',
    ].whereType<Object>().where((v) => '$v'.isNotEmpty).toList();

    final downloads = _rows(sections['downloads']);
    final reviews = _rows(sections['reviews']);
    final saved = _rows(sections['saved']);
    final likes = _rows(sections['likes']);
    final hidden = ['downloads', 'reviews', 'saved', 'likes']
        .where((k) => !sections.containsKey(k))
        .length;
    final empty = downloads.isEmpty &&
        reviews.isEmpty &&
        saved.isEmpty &&
        likes.isEmpty &&
        hidden < 4;

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.accent,
          backgroundColor: AppColors.surface,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 126),
            children: [
              const SyncourseHeader(title: 'Reader', showBack: true),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    CoverPlate(
                      seed: username,
                      imageUrl: avatarUrl,
                      width: 76,
                      height: 76,
                      radius: 999,
                      glyph: '👤',
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text('READER PROFILE',
                              style: TextStyle(
                                  fontSize: 9,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 1.1,
                                  color: AppColors.accent)),
                          const SizedBox(height: 4),
                          Text(name,
                              style: const TextStyle(
                                  fontSize: 26,
                                  fontWeight: FontWeight.w900,
                                  letterSpacing: -0.8,
                                  color: AppColors.text)),
                          const SizedBox(height: 4),
                          Text(
                            '@$username'
                            '${memberSince == null ? '' : ' · Member since ${_month(memberSince)}'}',
                            style: const TextStyle(
                                fontSize: 11.5, color: AppColors.dim),
                          ),
                          if (studyBits.isNotEmpty) ...[
                            const SizedBox(height: 4),
                            Text(
                              studyBits.join(' · '),
                              style: const TextStyle(
                                  fontSize: 11.5, color: AppColors.dim),
                            ),
                          ],
                          const SizedBox(height: 6),
                          Text(
                            '$_followers ${_followers == 1 ? 'follower' : 'followers'} · $followingCount following',
                            style: const TextStyle(
                                fontSize: 10.5, color: AppColors.ink5),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                child: Row(
                  children: [
                    if (isSelf)
                      OutlinedButton.icon(
                        onPressed: () => Navigator.pushNamed(context, '/me'),
                        icon: const Icon(Icons.person_outline, size: 15),
                        label: const Text('Edit your profile'),
                      )
                    else
                      FilledButton.icon(
                        onPressed: _followBusy ? null : _toggleFollow,
                        icon: Icon(
                          _following
                              ? Icons.person_add_alt_1
                              : Icons.person_add_alt,
                          size: 15,
                        ),
                        label: Text(_following ? 'Following' : 'Follow'),
                      ),
                    const SizedBox(width: 10),
                    OutlinedButton(
                      onPressed: () =>
                          Navigator.pushNamed(context, '/circles'),
                      child: const Text('Community'),
                    ),
                  ],
                ),
              ),
              if (empty)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 40, 16, 0),
                  child: StatusView(
                    icon: Icons.spa_outlined,
                    title: 'Nothing shared yet',
                    message: isSelf
                        ? 'Download, save or review a course and it will appear here.'
                        : '$name has not shared any activity yet.',
                    actionLabel: 'Browse courses',
                    onAction: () =>
                        Navigator.pushNamed(context, '/browse'),
                  ),
                )
              else ...[
                if (downloads.isNotEmpty)
                  _Section(
                    title: 'Downloaded',
                    count: downloads.length,
                    children: [
                      for (final r in downloads) _CourseLink(row: r),
                    ],
                  ),
                if (reviews.isNotEmpty)
                  _Section(
                    title: 'Reviews',
                    count: reviews.length,
                    children: [
                      for (final r in reviews) _ReviewRow(row: r),
                    ],
                  ),
                if (saved.isNotEmpty)
                  _Section(
                    title: 'Saved',
                    count: saved.length,
                    children: [
                      for (final r in saved) _CourseLink(row: r),
                    ],
                  ),
                if (likes.isNotEmpty)
                  _Section(
                    title: 'Liked',
                    count: likes.length,
                    children: [
                      for (final r in likes) _CourseLink(row: r),
                    ],
                  ),
              ],
              if (hidden > 0)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 26, 16, 0),
                  child: Text(
                    isSelf
                        ? 'Some sections are hidden by your privacy settings. Change them in Me → Privacy.'
                        : '$name keeps ${hidden == 4 ? 'their activity' : 'some activity'} private.',
                    style: const TextStyle(
                        fontSize: 11, height: 1.6, color: AppColors.dim),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  static List<Map<String, dynamic>> _rows(dynamic value) => ((value as List?) ??
          const [])
      .map((e) => Map<String, dynamic>.from(e as Map))
      .toList();

  static String _month(DateTime d) =>
      '${d.day} ${_months[d.month - 1]} ${d.year}';
}

class _Section extends StatelessWidget {
  const _Section({
    required this.title,
    required this.count,
    required this.children,
  });
  final String title;
  final int count;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 28, 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(title,
                  style: const TextStyle(
                      fontSize: 15, fontWeight: FontWeight.w800)),
              const SizedBox(width: 6),
              Text('$count',
                  style: const TextStyle(
                      fontSize: 10.5, color: AppColors.dim)),
            ],
          ),
          const SizedBox(height: 10),
          ...children,
        ],
      ),
    );
  }
}

class _CourseLink extends StatelessWidget {
  const _CourseLink({required this.row});
  final Map<String, dynamic> row;

  @override
  Widget build(BuildContext context) {
    final course = (row['course'] as Map?) ?? const {};
    final slug = course['slug'] as String? ?? '';
    final title = course['title'] as String? ?? 'Course';
    final when = DateTime.tryParse(row['createdAt'] as String? ?? '');
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        onTap: slug.isEmpty
            ? null
            : () => Navigator.pushNamed(context, '/courses/$slug'),
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: AppColors.surface,
            border: Border.all(color: AppColors.border),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              CoverPlate(
                seed: slug,
                imageUrl: course['thumbnailUrl'] as String?,
                width: 64,
                height: 40,
                radius: 8,
                glyph: '🎓',
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            fontSize: 13,
                            height: 1.35,
                            fontWeight: FontWeight.w600,
                            color: AppColors.ink1)),
                    if (when != null)
                      Text(
                        _PublicProfileScreenState._month(when),
                        style: const TextStyle(
                            fontSize: 9.5, color: AppColors.ink5),
                      ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReviewRow extends StatelessWidget {
  const _ReviewRow({required this.row});
  final Map<String, dynamic> row;

  @override
  Widget build(BuildContext context) {
    final course = (row['course'] as Map?) ?? const {};
    final slug = course['slug'] as String? ?? '';
    final title = course['title'] as String? ?? 'Course';
    final rating = (row['rating'] as num?)?.toInt() ?? 0;
    final body = row['body'] as String? ?? '';
    final when = DateTime.tryParse(row['createdAt'] as String? ?? '');
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              if (rating > 0) ...[
                const Icon(Icons.star, size: 12, color: AppColors.accent),
                const SizedBox(width: 3),
                Text('$rating',
                    style: const TextStyle(
                        fontSize: 11, fontWeight: FontWeight.w700)),
                const SizedBox(width: 8),
              ],
              Expanded(
                child: InkWell(
                  onTap: slug.isEmpty
                      ? null
                      : () => Navigator.pushNamed(
                          context, '/courses/$slug'),
                  child: Text(title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 12.5,
                          fontWeight: FontWeight.w600,
                          color: AppColors.accent)),
                ),
              ),
              if (when != null)
                Text(_PublicProfileScreenState._month(when),
                    style: const TextStyle(
                        fontSize: 9, color: AppColors.ink5)),
            ],
          ),
          if (body.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text('“$body”',
                style: const TextStyle(
                    fontSize: 12, height: 1.6, color: AppColors.dim)),
          ],
        ],
      ),
    );
  }
}

const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
