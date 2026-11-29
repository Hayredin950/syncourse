import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// `/my-learning` — saved, liked and downloaded courses in one place.
class MyLearningScreen extends StatefulWidget {
  const MyLearningScreen({super.key});

  @override
  State<MyLearningScreen> createState() => _MyLearningScreenState();
}

class _MyLearningScreenState extends State<MyLearningScreen> {
  late Future<MyLearning> _learning;
  final _searchController = TextEditingController();
  int _tab = 0;
  bool _initialised = false;
  String _sort = 'newest';
  bool _premiumOnly = false;
  bool _grid = true;
  String _level = 'all';
  String _query = '';

  @override
  void initState() {
    super.initState();
    _learning = Api.myLearning();
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_initialised) return;
    _initialised = true;
    final args = ModalRoute.of(context)?.settings.arguments;
    if (args is Map) {
      final tab = args['tab'];
      if (tab is int && tab >= 0 && tab <= 2) _tab = tab;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: FutureBuilder<MyLearning>(
          future: _learning,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snapshot.hasError) {
              final needsAuth = snapshot.error is ApiException &&
                  (snapshot.error as ApiException).status == 401;
              return Column(
                children: [
                  SyncourseHeader(showBack: true, title: 'My library'),
                  Expanded(
                    child: StatusView(
                      icon: needsAuth
                          ? Icons.lock_outline
                          : Icons.cloud_off_outlined,
                      title: needsAuth
                          ? 'Sign in to see your learning'
                          : 'We couldn\'t load your library',
                      message: needsAuth
                          ? 'Saved, liked and downloaded courses follow your account.'
                          : '${snapshot.error}',
                      actionLabel: needsAuth ? 'Sign in' : 'Try again',
                      onAction: needsAuth
                          ? () async {
                              await Navigator.pushNamed(context, '/auth');
                              if (mounted) {
                                setState(() {
                                  _learning = Api.myLearning();
                                });
                              }
                            }
                          : () => setState(() {
                                _learning = Api.myLearning();
                              }),
                    ),
                  ),
                ],
              );
            }
            final data = snapshot.data!;
            final lists = [
              (label: 'Saved', icon: Icons.bookmark_border, items: data.saved),
              (label: 'Liked', icon: Icons.favorite_border, items: data.liked),
              (
                label: 'Downloaded',
                icon: Icons.download_outlined,
                items: data.downloaded
              ),
            ];
            final all = lists[_tab].items;
            final levels = (all
                    .map((i) => i.level)
                    .whereType<String>()
                    .where((l) => l.isNotEmpty)
                    .toSet()
                    .toList()
                  ..sort());
            final needle = _query.trim().toLowerCase();
            final items = all.where((i) {
              if (_premiumOnly && !i.isPremium) return false;
              if (_level != 'all' && i.level != _level) return false;
              if (needle.isNotEmpty &&
                  !i.title.toLowerCase().contains(needle) &&
                  !(i.description ?? '').toLowerCase().contains(needle)) {
                return false;
              }
              return true;
            }).toList();
            if (_sort == 'a-z') {
              items.sort((a, b) => a.title.toLowerCase().compareTo(b.title.toLowerCase()));
            } else if (_sort == 'rating') {
              items.sort((a, b) => b.ratingAvg.compareTo(a.ratingAvg));
            } else if (_sort == 'premium') {
              items.sort((a, b) => (b.isPremium ? 1 : 0) - (a.isPremium ? 1 : 0));
            } else {
              DateTime at(MyLearningItem i) =>
                  i.downloadedAt ?? i.savedAt ?? i.likedAt ?? i.addedAt ?? DateTime(1970);
              items.sort((a, b) => at(b).compareTo(at(a)));
            }
            return Column(
              children: [
                SyncourseHeader(showBack: true, title: 'My library'),
                const Padding(
                  padding: EdgeInsets.fromLTRB(16, 0, 16, 0),
                  child: Align(
                    alignment: Alignment.centerLeft,
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text('YOUR LIBRARY',
                            style: TextStyle(
                                fontSize: 9,
                                fontWeight: FontWeight.w800,
                                letterSpacing: 1.1,
                                color: AppColors.accent)),
                        SizedBox(height: 4),
                        Text('Everything you keep',
                            style: TextStyle(
                                fontSize: 27,
                                fontWeight: FontWeight.w900,
                                letterSpacing: -0.9,
                                color: AppColors.text)),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: Row(
                    children: [
                      for (var i = 0; i < lists.length; i++) ...[
                        if (i > 0) const SizedBox(width: 8),
                        Expanded(
                          child: GestureDetector(
                            onTap: () => setState(() {
                              _tab = i;
                              _level = 'all';
                            }),
                            child: Container(
                              padding: const EdgeInsets.symmetric(vertical: 9),
                              decoration: BoxDecoration(
                                color: _tab == i
                                    ? AppColors.accentSoft
                                    : AppColors.surfaceSunk,
                                borderRadius: BorderRadius.circular(999),
                                border: Border.all(
                                    color: _tab == i
                                        ? AppColors.accent.withValues(alpha: .5)
                                        : AppColors.border),
                              ),
                              child: Row(
                                mainAxisAlignment: MainAxisAlignment.center,
                                children: [
                                  Icon(lists[i].icon,
                                      size: 14,
                                      color: _tab == i
                                          ? AppColors.accent
                                          : AppColors.dim),
                                  const SizedBox(width: 5),
                                  Text(
                                    '${lists[i].label} ${lists[i].items.length}',
                                    style: TextStyle(
                                        fontSize: 11.5,
                                        fontWeight: FontWeight.w700,
                                        color: _tab == i
                                            ? AppColors.accent
                                            : AppColors.ink4),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(height: 10),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: TextField(
                    controller: _searchController,
                    onChanged: (v) => setState(() => _query = v),
                    style: const TextStyle(fontSize: 13, color: AppColors.text),
                    decoration: InputDecoration(
                      hintText: 'Search your library…',
                      prefixIcon: const Icon(Icons.search,
                          size: 18, color: AppColors.dim),
                      suffixIcon: _query.isEmpty
                          ? null
                          : IconButton(
                              icon: const Icon(Icons.close, size: 16),
                              onPressed: () {
                                _searchController.clear();
                                setState(() => _query = '');
                              },
                            ),
                      contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 11),
                    ),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 8, 2),
                  child: Row(
                    children: [
                      DropdownButtonHideUnderline(
                        child: DropdownButton<String>(
                          value: _sort,
                          isDense: true,
                          dropdownColor: AppColors.surfaceRaised,
                          style: const TextStyle(
                              fontSize: 12, color: AppColors.ink2),
                          items: const [
                            DropdownMenuItem(
                                value: 'newest', child: Text('Newest first')),
                            DropdownMenuItem(
                                value: 'rating', child: Text('Top rated')),
                            DropdownMenuItem(value: 'a-z', child: Text('A–Z')),
                            DropdownMenuItem(
                                value: 'premium',
                                child: Text('Premium first')),
                          ],
                          onChanged: (v) =>
                              setState(() => _sort = v ?? 'newest'),
                        ),
                      ),
                      if (levels.length > 1) ...[
                        const SizedBox(width: 12),
                        DropdownButtonHideUnderline(
                          child: DropdownButton<String>(
                            value:
                                levels.contains(_level) ? _level : 'all',
                            isDense: true,
                            dropdownColor: AppColors.surfaceRaised,
                            style: const TextStyle(
                                fontSize: 12, color: AppColors.ink2),
                            items: [
                              const DropdownMenuItem(
                                  value: 'all', child: Text('All levels')),
                              for (final l in levels)
                                DropdownMenuItem(value: l, child: Text(l)),
                            ],
                            onChanged: (v) =>
                                setState(() => _level = v ?? 'all'),
                          ),
                        ),
                      ],
                      const Spacer(),
                      IconButton(
                        tooltip:
                            _premiumOnly ? 'All plans' : 'Premium only',
                        onPressed: () => setState(
                            () => _premiumOnly = !_premiumOnly),
                        icon: Icon(
                          _premiumOnly
                              ? Icons.workspace_premium
                              : Icons.workspace_premium_outlined,
                          size: 19,
                        ),
                        color:
                            _premiumOnly ? AppColors.accent : AppColors.dim,
                      ),
                      IconButton(
                        tooltip: _grid ? 'List view' : 'Grid view',
                        onPressed: () => setState(() => _grid = !_grid),
                        icon: Icon(
                          _grid
                              ? Icons.view_list_outlined
                              : Icons.grid_view_outlined,
                          size: 20,
                        ),
                        color: AppColors.ink3,
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 4),
                Expanded(
                  child: items.isEmpty
                      ? StatusView(
                          icon: lists[_tab].icon,
                          title:
                              'Nothing ${lists[_tab].label.toLowerCase()} yet',
                          message: _tab == 0
                              ? 'Save a course with the bookmark on any card and it lands here.'
                              : _tab == 1
                                  ? 'Like a course from its page and it shows up here.'
                                  : 'Downloads through the bot or the app are listed here.',
                          actionLabel: 'Browse courses',
                          onAction: () =>
                              Navigator.pushNamed(context, '/browse'),
                        )
                      : RefreshIndicator(
                          onRefresh: () async {
                            setState(() {
                              _learning = Api.myLearning();
                            });
                            await _learning;
                          },
                          color: AppColors.accent,
                          backgroundColor: AppColors.surface,
                          child: _grid
                              ? GridView.builder(
                                  padding: const EdgeInsets.fromLTRB(
                                      16, 8, 16, 126),
                                  gridDelegate:
                                      const SliverGridDelegateWithFixedCrossAxisCount(
                                    crossAxisCount: 2,
                                    mainAxisSpacing: 18,
                                    crossAxisSpacing: 12,
                                    childAspectRatio: .58,
                                  ),
                                  itemCount: items.length,
                                  itemBuilder: (_, i) => _LibraryCard(
                                      item: items[i], tab: _tab),
                                )
                              : ListView.separated(
                                  padding: const EdgeInsets.fromLTRB(
                                      16, 4, 16, 126),
                                  itemCount: items.length,
                                  separatorBuilder: (_, __) =>
                                      const DividerLine(
                                          indent: 0, endIndent: 0),
                                  itemBuilder: (_, i) =>
                                      _ItemRow(item: items[i]),
                                ),
                        ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}

class _LibraryCard extends StatelessWidget {
  const _LibraryCard({required this.item, required this.tab});
  final MyLearningItem item;
  final int tab;

  @override
  Widget build(BuildContext context) {
    final when =
        item.downloadedAt ?? item.savedAt ?? item.likedAt ?? item.addedAt;
    const stamps = ['Saved', 'Liked', 'Downloaded'];
    return InkWell(
      onTap: () => Navigator.pushNamed(context, '/courses/${item.slug}'),
      borderRadius: BorderRadius.circular(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Stack(
              fit: StackFit.expand,
              children: [
                CoverPlate(
                  seed: item.slug,
                  imageUrl: item.thumbnailUrl,
                  radius: 12,
                  glyph: '🎓',
                ),
                if (item.isPremium)
                  Positioned(
                    top: 8,
                    left: 8,
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: AppColors.accent,
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: const Text(
                        'Premium',
                        style: TextStyle(
                            fontSize: 8.5,
                            fontWeight: FontWeight.w800,
                            color: Color(0xFF161310)),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          Text(
            item.title,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
                fontSize: 13,
                height: 1.25,
                fontWeight: FontWeight.w700,
                color: AppColors.ink1),
          ),
          const SizedBox(height: 3),
          Row(
            children: [
              if (item.ratingCount > 0) ...[
                const Icon(Icons.star, size: 11, color: AppColors.accent),
                const SizedBox(width: 3),
                Text(item.ratingAvg.toStringAsFixed(1),
                    style: const TextStyle(
                        fontSize: 10.5, color: AppColors.ink4)),
                const SizedBox(width: 6),
              ],
              Expanded(
                child: Text(
                  item.level ?? '',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                      fontSize: 10.5, color: AppColors.dim),
                ),
              ),
            ],
          ),
          if (when != null)
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Text(
                '${stamps[tab]} ${_ItemRow._date(when)}',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 9.5, color: AppColors.ink5),
              ),
            ),
        ],
      ),
    );
  }
}

class _ItemRow extends StatelessWidget {
  const _ItemRow({required this.item});
  final MyLearningItem item;

  @override
  Widget build(BuildContext context) {
    final bits = [
      if (item.isPremium) 'Premium',
      if (item.downloadedAt != null) 'Downloaded ${_date(item.downloadedAt!)}',
      if (item.savedAt != null) 'Saved ${_date(item.savedAt!)}',
      if (item.likedAt != null) 'Liked ${_date(item.likedAt!)}',
    ];
    return InkWell(
      onTap: () => Navigator.pushNamed(context, '/courses/${item.slug}'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 11),
        child: Row(
          children: [
            CoverPlate(
              seed: item.slug,
              imageUrl: item.thumbnailUrl,
              width: 82,
              height: 58,
              radius: 8,
              glyph: '🎓',
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(item.title,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 14,
                          height: 1.25,
                          fontWeight: FontWeight.w700,
                          color: AppColors.ink1)),
                  const SizedBox(height: 4),
                  Text(
                    bits.isEmpty
                        ? [
                            if (item.level != null) item.level!,
                            if (item.lessonCount > 0)
                              '${item.lessonCount} lessons',
                          ].join(' · ')
                        : bits.join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 11, color: AppColors.dim),
                  ),
                ],
              ),
            ),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }

  static String _date(DateTime d) =>
      '${d.day} ${_months[d.month - 1]} ${d.year}';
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
