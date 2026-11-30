import 'dart:async';
import 'dart:io';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_pdfview/flutter_pdfview.dart';
import 'package:http/http.dart' as http;
import 'package:just_audio/just_audio.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:video_player/video_player.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/staff_edit.dart';
import '../widgets/ui.dart';

const _panelDecoration = BoxDecoration(
  color: AppColors.surface,
  border: Border.fromBorderSide(BorderSide(color: AppColors.border)),
  borderRadius: BorderRadius.all(Radius.circular(14)),
);

/// The resource library — cheat-sheets, roadmaps and notes, split from Browse
/// exactly as the web does. Filters stay on the sheet; results are a grid.
class ResourcesScreen extends StatefulWidget {
  const ResourcesScreen({
    super.key,
    this.initialType,
    this.initialCategory,
    this.initialCategoryName,
    this.initialTag,
  });

  /// A shelf links straight into a filtered library — `/resources?category=…`
  /// on the web, and the same thing through route arguments here.
  final String? initialType;
  final String? initialCategory;
  final String? initialCategoryName;
  final String? initialTag;

  @override
  State<ResourcesScreen> createState() => _ResourcesScreenState();
}

const _perPage = 24;

/// The index is grouped by what the document is for, not by the order the types
/// happen to sit in the database — the same four groups as the web's
/// `/resources`. "Cheat-sheets, roadmaps, books, lecture notes, mid exams" in
/// one strip made a reference shelf look like an exam shelf.
class _ResourceGroup {
  const _ResourceGroup(this.id, this.label, this.types);
  final String id;
  final String label;
  final List<String> types;
}

const _resourceGroups = <_ResourceGroup>[
  _ResourceGroup('reference', 'Reference', ['cheat-sheet', 'roadmap', 'note']),
  _ResourceGroup('books', 'Books', ['book']),
  _ResourceGroup(
      'coursework', 'Course material', ['notes', 'lecture-notes', 'slides']),
  _ResourceGroup('exams', 'Exams', ['test', 'mid', 'exam']),
];

const _typePlural = <String, String>{
  'cheat-sheet': 'Cheat-sheets',
  'roadmap': 'Roadmaps',
  'note': 'Useful notes',
  'book': 'Books',
  'notes': 'Notes',
  'lecture-notes': 'Lecture notes',
  'slides': 'Slides',
  'test': 'Tests',
  'mid': 'Mid exams',
  'exam': 'Final exams',
};

String _glyphFor(String type) {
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

String _compact(int n) {
  if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(1)}M';
  if (n >= 1000) return '${(n / 1000).toStringAsFixed(1)}k';
  return '$n';
}

class _ResourcesScreenState extends State<ResourcesScreen> {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  Timer? _debounce;
  String _type = '';
  String _group = '';
  String _category = '';
  String _tag = '';
  String _sort = 'newest';
  String _query = '';
  final _items = <ResourceSummary>[];
  int _total = 0;
  Map<String, int> _counts = const {};
  List<Map<String, dynamic>> _categories = const [];
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;
  int _request = 0;

  @override
  void initState() {
    super.initState();
    _type = widget.initialType ?? '';
    _category = widget.initialCategory ?? '';
    _tag = widget.initialTag ?? '';
    // The web pairs its "Show more" button with an infinite-scroll sentinel;
    // on a phone the button alone makes the library feel short.
    _scroll.addListener(() {
      if (!_scroll.hasClients) return;
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 420) {
        if (!_loading &&
            !_loadingMore &&
            _items.length < _total &&
            _error == null) {
          _load(reset: false);
        }
      }
    });
    _load(reset: true);
  }

  Future<void> _load({required bool reset}) async {
    final request = ++_request;
    setState(() {
      if (reset) {
        _loading = true;
        _error = null;
      } else {
        _loadingMore = true;
      }
    });
    try {
      final data = await Api.resources(
        type: _type.isEmpty ? null : _type,
        group: _group.isEmpty ? null : _group,
        category: _category.isEmpty ? null : _category,
        tag: _tag.isEmpty ? null : _tag,
        query: _query.isEmpty ? null : _query,
        sort: _sort,
        limit: _perPage,
        offset: reset ? 0 : _items.length,
      );
      if (!mounted || request != _request) return;
      setState(() {
        if (reset) _items.clear();
        _items.addAll(data.results);
        _total = data.total;
        _counts = data.counts;
        _categories = data.categories;
        _loading = false;
        _loadingMore = false;
      });
    } catch (e) {
      if (!mounted || request != _request) return;
      setState(() {
        _error = '$e';
        _loading = false;
        _loadingMore = false;
      });
    }
  }

  /// Changing a filter always returns to the first page, like the web.
  void _apply({
    String? group,
    String? type,
    String? category,
    String? tag,
    String? sort,
  }) {
    setState(() {
      if (group != null) {
        _group = group;
        _type = '';
      }
      if (type != null) _type = type;
      if (category != null) _category = category;
      if (tag != null) _tag = tag;
      if (sort != null) _sort = sort;
    });
    _load(reset: true);
  }

  void _searchChanged(String value) {
    setState(() {});
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      _query = value.trim();
      _load(reset: true);
    });
  }

  _ResourceGroup? get _activeGroup {
    for (final g in _resourceGroups) {
      if (g.id == _group) return g;
    }
    for (final g in _resourceGroups) {
      if (g.types.contains(_type)) return g;
    }
    return null;
  }

  int _countFor(List<String> types) =>
      types.fold<int>(0, (sum, t) => sum + (_counts[t] ?? 0));

  int get _libraryTotal => _counts.values.fold<int>(0, (a, b) => a + b);

  bool get _narrowed =>
      _query.isNotEmpty ||
      _category.isNotEmpty ||
      _tag.isNotEmpty ||
      _type.isNotEmpty ||
      _group.isNotEmpty;

  /// A shelf that exists but holds nothing is not a failed search. Saying
  /// "nothing matches" there tells the reader to widen a filter they never set.
  _ResourceGroup? get _emptyShelf {
    final g = _activeGroup;
    if (g == null) return null;
    if (_query.isNotEmpty ||
        _category.isNotEmpty ||
        _tag.isNotEmpty ||
        _type.isNotEmpty) {
      return null;
    }
    return _countFor(g.types) == 0 ? g : null;
  }

  String get _sortLabel =>
      _sort == 'popular' ? 'Most read' : (_sort == 'a-z' ? 'A–Z' : 'Newest');

  @override
  void dispose() {
    _debounce?.cancel();
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final group = _activeGroup;
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            SyncourseHeader(
              title: 'Resources',
              showBack: Navigator.canPop(context),
            ),
            BrowseTabs(
              active: 'resources',
              onCourses: () =>
                  Navigator.pushReplacementNamed(context, '/browse'),
            ),
            const SizedBox(height: 10),
            Expanded(
              child: CustomScrollView(
                controller: _scroll,
                slivers: [
                  SliverToBoxAdapter(child: _intro()),
                  SliverToBoxAdapter(child: _toolbar()),
                  if (group != null)
                    SliverToBoxAdapter(child: _subTypes(group)),
                  if (_categories.isNotEmpty || _tag.isNotEmpty)
                    SliverToBoxAdapter(child: _pills()),
                  ..._results(),
                  SliverToBoxAdapter(child: _footer()),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _intro() {
    final parts = <String>[
      '${_libraryTotal > 0 ? _libraryTotal : _total} published',
    ];
    for (final g in _resourceGroups) {
      final n = _countFor(g.types);
      if (n > 0) parts.add('$n ${g.label.toLowerCase()}');
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('LIBRARY · REFERENCE',
              style: TextStyle(
                  fontSize: 9,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 1.1,
                  color: AppColors.accent)),
          const SizedBox(height: 3),
          const Text(
            'The whole library, sorted',
            style: TextStyle(
                fontSize: 26,
                height: 1.1,
                fontWeight: FontWeight.w900,
                letterSpacing: -0.8,
                color: AppColors.text),
          ),
          const SizedBox(height: 6),
          const Text(
            'Cheat-sheets, roadmaps and the notes worth keeping. Each one is published in full here — read it on the page, then take the files with you.',
            style: TextStyle(fontSize: 12, height: 1.5, color: AppColors.dim),
          ),
          const SizedBox(height: 8),
          Text(
            parts.join(' · '),
            style: const TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w600,
                letterSpacing: .2,
                color: AppColors.ink5),
          ),
        ],
      ),
    );
  }

  Widget _toolbar() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 10),
        SizedBox(
          height: 34,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            children: [
              _TabChip(
                label: 'All',
                count: _libraryTotal > 0 ? _libraryTotal : _total,
                active: _group.isEmpty && _type.isEmpty,
                onTap: () => _apply(group: '', type: ''),
              ),
              // Empty shelves stay hidden; a deep link to one still opens its
              // group so the filter is not a dead end.
              for (final g in _resourceGroups)
                if (_countFor(g.types) > 0 || _activeGroup?.id == g.id)
                  _TabChip(
                    label: g.label,
                    count: _countFor(g.types),
                    active: _activeGroup?.id == g.id,
                    onTap: () => _apply(
                      group: _group == g.id && _type.isEmpty ? '' : g.id,
                      type: '',
                    ),
                  ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 9, 16, 0),
          child: Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _search,
                  onChanged: _searchChanged,
                  style: const TextStyle(fontSize: 13),
                  decoration: InputDecoration(
                    isDense: true,
                    hintText: 'Search titles, text and tags…',
                    prefixIcon: const Icon(Icons.search,
                        size: 18, color: AppColors.dim),
                    suffixIcon: _search.text.isEmpty
                        ? null
                        : IconButton(
                            tooltip: 'Clear search',
                            onPressed: () {
                              _search.clear();
                              _query = '';
                              setState(() {});
                              _load(reset: true);
                            },
                            icon: const Icon(Icons.close,
                                size: 16, color: AppColors.dim),
                          ),
                  ),
                ),
              ),
              const SizedBox(width: 8),
              PopupMenuButton<String>(
                color: AppColors.surfaceRaised,
                onSelected: (v) => _apply(sort: v),
                itemBuilder: (_) => const [
                  PopupMenuItem(
                      value: 'newest',
                      child: Text('Newest', style: TextStyle(fontSize: 12.5))),
                  PopupMenuItem(
                      value: 'popular',
                      child:
                          Text('Most read', style: TextStyle(fontSize: 12.5))),
                  PopupMenuItem(
                      value: 'a-z',
                      child: Text('A–Z', style: TextStyle(fontSize: 12.5))),
                ],
                child: _Pill(
                  label: _sortLabel,
                  active: false,
                  icon: Icons.swap_vert,
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _subTypes(_ResourceGroup group) {
    final types =
        group.types.where((t) => (_counts[t] ?? 0) > 0 || _type == t).toList();
    if (types.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 9),
      child: SizedBox(
        height: 30,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          children: [
            for (final t in types)
              _Pill(
                label: '${_typePlural[t] ?? t}'
                    '${(_counts[t] ?? 0) > 0 ? ' ${_counts[t]}' : ''}',
                active: _type == t,
                onTap: () => _apply(type: _type == t ? '' : t),
              ),
          ],
        ),
      ),
    );
  }

  Widget _pills() {
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: SizedBox(
        height: 30,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          children: [
            if (_tag.isNotEmpty)
              _Pill(
                label: '#$_tag',
                active: true,
                icon: Icons.close,
                onTap: () => _apply(tag: ''),
              ),
            for (final c in _categories)
              _Pill(
                label: '${(c['icon'] as String?) ?? ''}'
                    '${(c['icon'] as String?)?.isNotEmpty == true ? ' ' : ''}'
                    '${c['name'] ?? ''} ${c['count'] ?? ''}',
                active: _category == c['slug'],
                onTap: () => _apply(
                    category: _category == c['slug']
                        ? ''
                        : (c['slug'] as String? ?? '')),
              ),
          ],
        ),
      ),
    );
  }

  List<Widget> _results() {
    if (_loading && _items.isEmpty) {
      return const [
        SliverFillRemaining(
          hasScrollBody: false,
          child: Center(child: CircularProgressIndicator()),
        ),
      ];
    }
    if (_error != null && _items.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: LoadError(
            message: _error!,
            onRetry: () => _load(reset: true),
          ),
        ),
      ];
    }
    if (_items.isEmpty) {
      return [SliverToBoxAdapter(child: _emptyPanel())];
    }

    final featured = _narrowed
        ? const <ResourceSummary>[]
        : _items.where((r) => r.isFeatured).take(2).toList();
    final featuredIds = featured.map((r) => r.id).toSet();
    final grid = _items.where((r) => !featuredIds.contains(r.id)).toList();

    return [
      if (featured.isNotEmpty)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Row(
                  children: [
                    Icon(Icons.auto_awesome, size: 13, color: AppColors.accent),
                    SizedBox(width: 5),
                    Text("EDITOR'S PICKS",
                        style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: AppColors.accent)),
                  ],
                ),
                const SizedBox(height: 8),
                for (final r in featured)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _ResourceFeature(resource: r),
                  ),
              ],
            ),
          ),
        ),
      if (grid.isNotEmpty)
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          sliver: SliverLayoutBuilder(
            builder: (context, constraints) {
              final columns = constraints.crossAxisExtent > 520 ? 3 : 2;
              return SliverGrid(
                gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                  crossAxisCount: columns,
                  crossAxisSpacing: 10,
                  mainAxisSpacing: 10,
                  mainAxisExtent: 228,
                ),
                delegate: SliverChildBuilderDelegate(
                  (_, i) => ResourceTile(resource: grid[i]),
                  childCount: grid.length,
                ),
              );
            },
          ),
        ),
      if (_items.length < _total)
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 0),
            child: OutlinedButton(
              onPressed: _loadingMore ? null : () => _load(reset: false),
              child: Text(
                _loadingMore
                    ? 'Loading…'
                    : 'Show more (${_total - _items.length} left)',
              ),
            ),
          ),
        ),
    ];
  }

  Widget _emptyPanel() {
    final shelf = _emptyShelf;
    final title = shelf != null
        ? 'Nothing in ${shelf.label} yet.'
        : _narrowed
            ? 'Nothing matches that.'
            : 'Nothing published yet.';
    final message = shelf != null
        ? 'This shelf is ready — nothing has been published here yet.'
        : _narrowed
            ? 'Try a broader search, or clear the filters.'
            : 'Cheat-sheets, roadmaps and notes published in the admin console appear here straight away.';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 0),
      child: Container(
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(16),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Icon(Icons.search, size: 26, color: AppColors.accent),
            const SizedBox(height: 10),
            Text(title,
                style:
                    const TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(message,
                style: const TextStyle(
                    fontSize: 12, height: 1.5, color: AppColors.dim)),
            const SizedBox(height: 12),
            if (shelf != null)
              OutlinedButton(
                onPressed: () => _apply(group: '', type: ''),
                child: const Text('Show all resources'),
              )
            else if (_narrowed)
              OutlinedButton(
                onPressed: () {
                  _search.clear();
                  _query = '';
                  _apply(
                      group: '',
                      type: '',
                      category: '',
                      tag: '',
                      sort: 'newest');
                },
                child: const Text('Clear filters'),
              ),
          ],
        ),
      ),
    );
  }

  Widget _footer() {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 20, 16, 126),
      child: Wrap(
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          const Text('Looking for a full course instead? ',
              style: TextStyle(fontSize: 11.5, color: AppColors.dim)),
          GestureDetector(
            onTap: () => Navigator.pushNamed(context, '/browse'),
            child: const Text(
              'Browse the catalogue',
              style: TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.accent),
            ),
          ),
          const Text('.',
              style: TextStyle(fontSize: 11.5, color: AppColors.dim)),
        ],
      ),
    );
  }
}

class _TabChip extends StatelessWidget {
  const _TabChip({
    required this.label,
    required this.active,
    required this.onTap,
    this.count,
  });

  final String label;
  final bool active;
  final VoidCallback onTap;
  final int? count;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(right: 7),
      child: GestureDetector(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
          decoration: BoxDecoration(
            color: active ? AppColors.accentSoft : AppColors.surfaceSunk,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(
                color: active
                    ? AppColors.accent.withValues(alpha: .45)
                    : AppColors.border),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(label,
                  style: TextStyle(
                      fontSize: 11.5,
                      fontWeight: FontWeight.w700,
                      color: active ? AppColors.accent : AppColors.ink4)),
              if (count != null && count! > 0) ...[
                const SizedBox(width: 5),
                Text('$count',
                    style: TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                        color: active ? AppColors.accent : AppColors.ink5)),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill({
    required this.label,
    required this.active,
    this.onTap,
    this.icon,
  });

  final String label;
  final bool active;
  final VoidCallback? onTap;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final body = Container(
      margin: const EdgeInsets.only(right: 7),
      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 6),
      decoration: BoxDecoration(
        color: active ? AppColors.accentSoft : AppColors.surfaceSunk,
        borderRadius: BorderRadius.circular(999),
        border: Border.all(
            color: active
                ? AppColors.accent.withValues(alpha: .45)
                : AppColors.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon,
                size: 12, color: active ? AppColors.accent : AppColors.dim),
            const SizedBox(width: 4),
          ],
          Text(label,
              style: TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w600,
                  color: active ? AppColors.accent : AppColors.ink4)),
        ],
      ),
    );
    return onTap == null ? body : GestureDetector(onTap: onTap, child: body);
  }
}

class _Tag extends StatelessWidget {
  const _Tag({required this.text, required this.tone});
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
      child: Text(text,
          style: const TextStyle(
              fontSize: 9, fontWeight: FontWeight.w700, color: Colors.white)),
    );
  }
}

/// The wide card at the top of the index. Same data as a grid tile, more of it:
/// editors pick these with the Featured switch, so the summary is worth showing.
class _ResourceFeature extends StatelessWidget {
  const _ResourceFeature({required this.resource});

  final ResourceSummary resource;

  @override
  Widget build(BuildContext context) {
    final category = resource.categoryName;
    return InkWell(
      onTap: () => Navigator.pushNamed(context, '/resources/${resource.slug}'),
      borderRadius: BorderRadius.circular(16),
      child: Container(
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(16),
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
                  height: 130,
                  radius: 0,
                  glyph: _glyphFor(resource.type),
                ),
                Positioned(
                  left: 10,
                  top: 10,
                  child: _Tag(text: resource.typeLabel, tone: Colors.black54),
                ),
                if (resource.isPremium)
                  const Positioned(
                    right: 10,
                    top: 10,
                    child: _Tag(text: 'Premium', tone: AppColors.accent),
                  ),
                if (resource.isNew)
                  const Positioned(
                    left: 10,
                    bottom: 10,
                    child: _Tag(text: 'NEW', tone: AppColors.success),
                  ),
              ],
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(13, 11, 13, 13),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${resource.typeLabel}'
                    '${category.isEmpty ? '' : ' · $category'}',
                    style: const TextStyle(
                        fontSize: 10,
                        fontWeight: FontWeight.w700,
                        color: AppColors.accent),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    resource.title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 16,
                        height: 1.25,
                        fontWeight: FontWeight.w800,
                        color: AppColors.text),
                  ),
                  if (resource.summary?.trim().isNotEmpty == true) ...[
                    const SizedBox(height: 5),
                    Text(
                      resource.summary!.trim(),
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 11.5, height: 1.45, color: AppColors.dim),
                    ),
                  ],
                  const SizedBox(height: 7),
                  Text(
                    '${resource.readMinutes} min read'
                    '${resource.mediaCount > 0 ? ' · ${resource.mediaCount} attachment${resource.mediaCount == 1 ? '' : 's'}' : ''}'
                    '${resource.viewCount > 0 ? ' · ${_compact(resource.viewCount)} views' : ''}',
                    style: const TextStyle(fontSize: 10, color: AppColors.ink5),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// One resource: the full published body, its attachments opened in-app, and
/// the same facts the web detail page puts beside them.
///
/// The app used to hand every attachment to the system browser, which turned
/// "read the notes" into "download a file and find it again". Images open in a
/// gallery, video and audio play inline, PDFs render in a reader — and only an
/// explicit Download leaves the app.
class ResourceDetailScreen extends StatefulWidget {
  const ResourceDetailScreen({super.key, required this.slug});
  final String slug;

  @override
  State<ResourceDetailScreen> createState() => _ResourceDetailScreenState();
}

class _ResourceDetailScreenState extends State<ResourceDetailScreen> {
  final _scroll = ScrollController();
  final _filesKey = GlobalKey();
  final _headingKeys = <String, GlobalKey>{};
  ResourceDetail? _r;
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final r = await Api.resourceDetail(widget.slug);
      if (!mounted) return;
      _headingKeys
        ..clear()
        ..addEntries(_toc(r.bodyMd).map((h) => MapEntry(h.id, GlobalKey())));
      setState(() {
        _r = r;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = '$e';
        _loading = false;
      });
    }
  }

  /// Views and downloads are counted apart, so "opened" and "kept" stay
  /// distinct — the same `POST /resources/:slug/download` the web fires.
  void _noteDownload() {
    unawaited(Api.resourceDownload(widget.slug).catchError((_) {}));
  }

  Future<void> _share() async {
    final r = _r;
    if (r == null) return;
    final url = '$_webBase/resources/${r.summary.slug}';
    try {
      await SharePlus.instance.share(
        ShareParams(title: r.summary.title, uri: Uri.parse(url)),
      );
    } catch (_) {
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        ScaffoldMessenger.of(context)
          ..hideCurrentSnackBar()
          ..showSnackBar(const SnackBar(content: Text('Link copied')));
      }
    }
  }

  void _jumpTo(GlobalKey key) {
    final ctx = key.currentContext;
    if (ctx == null) return;
    Scrollable.ensureVisible(
      ctx,
      duration: const Duration(milliseconds: 320),
      curve: Curves.easeOutCubic,
      alignment: .06,
    );
  }

  void _openLightbox(List<Map<String, dynamic>> images, int index) {
    Navigator.of(context).push(
      PageRouteBuilder(
        opaque: true,
        pageBuilder: (_, __, ___) => _LightboxPage(
          images: images,
          initialIndex: index,
          onDownload: _noteDownload,
        ),
      ),
    );
  }

  void _openTag(String tag) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => ResourcesScreen(initialTag: tag),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(
        body: SafeArea(
          child: Column(
            children: [
              SyncourseHeader(showBack: true),
              Expanded(child: Center(child: CircularProgressIndicator())),
            ],
          ),
        ),
      );
    }
    if (_error != null || _r == null) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              const SyncourseHeader(showBack: true),
              Expanded(
                child: LoadError(
                  message: _error ?? 'Resource unavailable',
                  onRetry: _load,
                ),
              ),
            ],
          ),
        ),
      );
    }
    final r = _r!;
    final s = r.summary;
    final media = r.media;
    final images =
        media.where((m) => _kind(m) == 'image' && _url(m) != null).toList();
    final videos = media.where((m) => _kind(m) == 'video').toList();
    final audio = media.where((m) => _kind(m) == 'audio').toList();
    final pdfs = media.where((m) => _kind(m) == 'pdf').toList();
    final links =
        media.where((m) => _kind(m) == 'link' && _url(m) != null).toList();
    final extras = media
        .where((m) => _kind(m) != 'link' && _plainKinds.contains(_kind(m)))
        .toList();
    final toc = _toc(r.bodyMd);
    final nothingPublished =
        !r.locked && r.bodyMd.trim().isEmpty && media.isEmpty;
    final updated = _date(r.updatedAt) != _date(s.publishedAt);

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: ListView(
          controller: _scroll,
          padding: const EdgeInsets.only(bottom: 40),
          children: [
            SyncourseHeader(showBack: true, title: s.typeLabel),
            StaffEditLink(
              href: adminEditHref(
                '/admin/resources/edit?slug=${Uri.encodeQueryComponent(s.slug)}',
                from: '/resources/${s.slug}',
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: _Hero(
                r: r,
                extras: extras.length,
                updated: updated,
                onFiles: extras.isEmpty ? null : () => _jumpTo(_filesKey),
                onShare: _share,
                onTag: _openTag,
              ),
            ),
            if (r.locked)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 18, 16, 0),
                child: _EmptyPanel(
                  icon: Icons.lock_outline,
                  title:
                      'This ${s.typeLabel.toLowerCase()} is part of Premium.',
                  message:
                      'Upgrade to read the full body and download the attached files.',
                  action: FilledButton(
                    onPressed: () => Navigator.pushNamed(context, '/premium'),
                    child: const Text('Go Premium'),
                  ),
                ),
              )
            else ...[
              if (nothingPublished)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 18, 16, 0),
                  child: _EmptyPanel(
                    icon: Icons.article_outlined,
                    title: 'Nothing published here yet.',
                    message:
                        'This ${s.typeLabel.toLowerCase()} has no body and no files attached — an editor still has to fill it in.',
                  ),
                ),
              if (images.isNotEmpty)
                _Section(
                  title:
                      images.length == 1 ? 'Image' : '${images.length} images',
                  hint: 'Tap to enlarge',
                  child: _Gallery(
                    images: images,
                    onOpen: (i) => _openLightbox(images, i),
                  ),
                ),
              for (final m in videos)
                _VideoBlock(media: m, onDownload: _noteDownload),
              if (audio.isNotEmpty)
                _Section(
                  title: 'Audio',
                  child: Column(
                    children: [
                      for (final m in audio)
                        _AudioBlock(media: m, onDownload: _noteDownload),
                    ],
                  ),
                ),
              if (r.bodyMd.trim().isNotEmpty)
                _Section(
                  title: 'Read',
                  hint: '${s.readMinutes} min',
                  child: _Body(bodyMd: r.bodyMd, headingKeys: _headingKeys),
                ),
              if (pdfs.isNotEmpty)
                _Section(
                  title: pdfs.length == 1
                      ? 'Document'
                      : '${pdfs.length} documents',
                  hint: 'Read here or take it with you',
                  child: Column(
                    children: [
                      for (final m in pdfs)
                        _PdfBlock(media: m, onDownload: _noteDownload),
                    ],
                  ),
                ),
              if (extras.isNotEmpty)
                Container(
                  key: _filesKey,
                  child: _Section(
                    title: 'Also attached',
                    hint: _plural(extras.length, 'file'),
                    child: Container(
                      padding: const EdgeInsets.all(12),
                      decoration: _panelDecoration,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Files with no viewer of their own. Mirrored files download straight from storage; the rest open in Telegram, where the bot sends you the original.',
                            style: TextStyle(
                                fontSize: 11,
                                height: 1.55,
                                color: AppColors.dim),
                          ),
                          const SizedBox(height: 8),
                          for (final m in extras) _FileRow(media: m),
                        ],
                      ),
                    ),
                  ),
                ),
              if (links.isNotEmpty)
                _Section(
                  title: 'Links',
                  child: Container(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    decoration: _panelDecoration,
                    child: Column(
                      children: [for (final m in links) _LinkRow(media: m)],
                    ),
                  ),
                ),
              _Section(
                title: 'At a glance',
                child: _FactsPanel(r: r, updated: updated, onTag: _openTag),
              ),
              if (toc.length > 1)
                _Section(
                  title: 'On this page',
                  child: _TocPanel(
                    toc: toc,
                    onTap: (id) {
                      final key = _headingKeys[id];
                      if (key != null) _jumpTo(key);
                    },
                  ),
                ),
              if (s.tags.isNotEmpty)
                _Section(
                  title: 'Tags',
                  child: Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      for (final t in s.tags)
                        ActionChip(
                          label: Text(t),
                          onPressed: () => _openTag(t),
                          backgroundColor: AppColors.surfaceRaised,
                          side: const BorderSide(color: AppColors.border),
                          labelStyle: const TextStyle(
                              fontSize: 11.5, color: AppColors.ink3),
                        ),
                    ],
                  ),
                ),
              if (r.related.isNotEmpty) ...[
                SectionHead(
                  title: 'More like this',
                  onSeeAll: s.category != null
                      ? () => Navigator.push(
                            context,
                            MaterialPageRoute(
                              builder: (_) => ResourcesScreen(
                                initialCategory: s.category?['slug'] as String?,
                                initialCategoryName:
                                    s.category?['name'] as String?,
                              ),
                            ),
                          )
                      : null,
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: GridView.builder(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    gridDelegate:
                        const SliverGridDelegateWithFixedCrossAxisCount(
                      crossAxisCount: 2,
                      crossAxisSpacing: 10,
                      mainAxisSpacing: 10,
                      mainAxisExtent: 228,
                    ),
                    itemCount: r.related.length,
                    itemBuilder: (_, i) => ResourceTile(resource: r.related[i]),
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

const _webBase = 'https://syncourse.pages.dev';

const _plainKinds = ['doc', 'sheet', 'slide', 'archive', 'code', 'other'];

String _absUrl(String? url) {
  final u = url?.trim() ?? '';
  if (u.isEmpty) return '';
  if (u.startsWith('http')) return u;
  return '$apiBase$u';
}

String _kind(Map<String, dynamic> m) => m['kind'] as String? ?? 'other';
String? _url(Map<String, dynamic> m) {
  final u = (m['url'] as String?)?.trim();
  return (u == null || u.isEmpty) ? null : u;
}

String? _telegram(Map<String, dynamic> m) {
  final u = (m['telegramUrl'] as String?)?.trim();
  return (u == null || u.isEmpty) ? null : u;
}

String _mediaLabel(String kind) {
  switch (kind) {
    case 'image':
      return 'Image';
    case 'video':
      return 'Video';
    case 'audio':
      return 'Audio';
    case 'pdf':
      return 'PDF';
    case 'doc':
      return 'Document';
    case 'sheet':
      return 'Spreadsheet';
    case 'slide':
      return 'Slides';
    case 'archive':
      return 'Archive';
    case 'code':
      return 'Code';
    case 'link':
      return 'Link';
    default:
      return 'File';
  }
}

IconData _mediaIcon(String kind) {
  switch (kind) {
    case 'image':
      return Icons.image_outlined;
    case 'video':
      return Icons.play_circle_outline;
    case 'audio':
      return Icons.headphones_outlined;
    case 'pdf':
      return Icons.picture_as_pdf_outlined;
    case 'sheet':
      return Icons.table_chart_outlined;
    case 'slide':
      return Icons.slideshow_outlined;
    case 'archive':
      return Icons.folder_zip_outlined;
    case 'code':
      return Icons.code;
    case 'link':
      return Icons.link;
    default:
      return Icons.attach_file;
  }
}

bool _opaqueFileName(String name) {
  if (name.contains(RegExp(r'[\s._-]'))) return false;
  if (name.length < 16) return false;
  if (!name.contains(RegExp(r'\d'))) return false;
  final vowels =
      RegExp(r'[aeiou]', caseSensitive: false).allMatches(name).length;
  return vowels <= 2;
}

String _mediaTitle(Map<String, dynamic> m, String fallback) {
  final name = (m['fileName'] as String?)?.trim();
  if (name != null && name.isNotEmpty && !_opaqueFileName(name)) return name;
  final cap = (m['caption'] as String?)?.trim();
  if (cap != null && cap.isNotEmpty) return cap;
  return fallback;
}

String _sizeLabel(Map<String, dynamic> m) {
  final size = (m['fileSizeMb'] as num?)?.toDouble();
  if (size == null || size <= 0) return '';
  return '${size.toStringAsFixed(size >= 10 ? 0 : 1)} MB';
}

String _date(String? iso) {
  if (iso == null || iso.isEmpty) return '';
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  const months = [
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
  return '${months[d.month - 1]} ${d.day}, ${d.year}';
}

String _plural(int n, String one) => '$n $one${n == 1 ? '' : 's'}';

String _slugId(String text) => text
    .toLowerCase()
    .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
    .replaceAll(RegExp(r'^-+|-+$'), '');

List<({String text, int depth, String id})> _toc(String body) {
  final out = <({String text, int depth, String id})>[];
  for (final raw in body.split('\n')) {
    final m = RegExp(r'^(#{1,3})\s+(.*)$').firstMatch(raw.trimRight());
    if (m == null) continue;
    final depth = m.group(1)!.length;
    if (depth > 2) continue;
    final text = _stripInline(m.group(2)!.trim());
    if (text.isEmpty) continue;
    out.add((text: text, depth: depth, id: _slugId(text)));
  }
  return out;
}

String _stripInline(String text) => text
    .replaceAllMapped(RegExp(r'\*\*(.+?)\*\*'), (m) => m.group(1)!)
    .replaceAllMapped(RegExp(r'`(.+?)`'), (m) => m.group(1)!)
    .replaceAllMapped(RegExp(r'\[(.+?)\]\((.+?)\)'), (m) => m.group(1)!);

/// Save a mirrored file and hand it to the system's viewer.
Future<void> _downloadAndOpen(
    BuildContext context, String url, String name) async {
  final messenger = ScaffoldMessenger.of(context);
  try {
    final dir = await getTemporaryDirectory();
    final safe = name.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
    final file = File('${dir.path}/$safe');
    if (!await file.exists() || await file.length() == 0) {
      final res = await http.get(Uri.parse(_absUrl(url)));
      if (res.statusCode >= 400) {
        throw 'Download failed (${res.statusCode})';
      }
      await file.writeAsBytes(res.bodyBytes);
    }
    await OpenFilex.open(file.path);
  } catch (e) {
    messenger
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text('Could not open the file: $e')));
  }
}

/// Hero panel: the web's tinted banner, cover wash, kicker, meta strip and the
/// Files / original / Share actions.
class _Hero extends StatelessWidget {
  const _Hero({
    required this.r,
    required this.extras,
    required this.updated,
    required this.onFiles,
    required this.onShare,
    required this.onTag,
  });

  final ResourceDetail r;
  final int extras;
  final bool updated;
  final VoidCallback? onFiles;
  final VoidCallback onShare;
  final void Function(String tag) onTag;

  @override
  Widget build(BuildContext context) {
    final s = r.summary;
    final hue = hueFromString(s.slug).toDouble();
    final colorA = HSLColor.fromAHSL(1, (hue + 32) % 360, .44, .17).toColor();
    final colorB = HSLColor.fromAHSL(1, hue, .52, .10).toColor();
    final category = s.category;
    return ClipRRect(
      borderRadius: BorderRadius.circular(18),
      child: Stack(
        children: [
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [colorA, colorB, const Color(0xFF16120E)],
                  stops: const [0, .62, 1],
                ),
              ),
            ),
          ),
          if (s.coverUrl != null && s.coverUrl!.isNotEmpty)
            Positioned.fill(
              child: Opacity(
                opacity: .17,
                child: Image.network(s.coverUrl!, fit: BoxFit.cover),
              ),
            ),
          Positioned.fill(
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    Colors.black.withValues(alpha: .08),
                    Colors.black.withValues(alpha: .46),
                  ],
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 7,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text(_glyphFor(s.type),
                        style: const TextStyle(fontSize: 14)),
                    Text(
                      s.typeLabel.toUpperCase(),
                      style: const TextStyle(
                          fontSize: 9.5,
                          fontWeight: FontWeight.w800,
                          letterSpacing: 1,
                          color: AppColors.accent),
                    ),
                    if (category != null && (category['name'] ?? '') != '') ...[
                      const Text('·',
                          style:
                              TextStyle(fontSize: 11, color: AppColors.ink5)),
                      GestureDetector(
                        onTap: () => Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => ResourcesScreen(
                              initialCategory: category['slug'] as String?,
                              initialCategoryName: category['name'] as String?,
                            ),
                          ),
                        ),
                        child: Text(
                          '${category['icon'] ?? ''}${(category['icon'] ?? '') != '' ? ' ' : ''}${category['name']}',
                          style: const TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: AppColors.ink3),
                        ),
                      ),
                    ],
                    if (s.isPremium)
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 3),
                        decoration: BoxDecoration(
                          color: AppColors.accent,
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: const Text('Premium',
                            style: TextStyle(
                                fontSize: 9,
                                fontWeight: FontWeight.w800,
                                color: Colors.black)),
                      ),
                    if (s.isNew)
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 3),
                        decoration: BoxDecoration(
                          color: AppColors.success,
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: const Text('NEW',
                            style: TextStyle(
                                fontSize: 9,
                                fontWeight: FontWeight.w800,
                                letterSpacing: .3,
                                color: Color(0xFF10231A))),
                      ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  s.title,
                  style: const TextStyle(
                      fontSize: 27,
                      height: 1.12,
                      fontWeight: FontWeight.w900,
                      letterSpacing: -0.9,
                      color: AppColors.text),
                ),
                if ((s.summary ?? '').trim().isNotEmpty) ...[
                  const SizedBox(height: 9),
                  Text(
                    s.summary!.trim(),
                    style: const TextStyle(
                        fontSize: 13.5, height: 1.55, color: AppColors.ink3),
                  ),
                ],
                const SizedBox(height: 12),
                Wrap(
                  spacing: 13,
                  runSpacing: 6,
                  children: [
                    _MetaBit(
                      icon: s.type == 'book'
                          ? Icons.bookmark_border
                          : Icons.schedule,
                      text: s.type == 'book'
                          ? '${s.bookAuthor?.trim().isNotEmpty == true ? s.bookAuthor : 'Book'}'
                              '${(s.bookEdition ?? '').isNotEmpty ? ' · ${s.bookEdition}' : ''}'
                              '${s.bookYear != null ? ' · ${s.bookYear}' : ''}'
                          : '${s.readMinutes} min read',
                    ),
                    if (s.yearOfStudy != null ||
                        (s.courseCode ?? '').isNotEmpty)
                      _MetaBit(
                        icon: Icons.school_outlined,
                        text: [
                          if (s.yearOfStudy != null) 'Year ${s.yearOfStudy}',
                          if ((s.courseCode ?? '').isNotEmpty) s.courseCode!,
                        ].join(' · '),
                      ),
                    if (r.media.isNotEmpty)
                      _MetaBit(
                          icon: Icons.attach_file,
                          text: _plural(r.media.length, 'file')),
                    _MetaBit(
                        icon: Icons.visibility_outlined,
                        text: '${_compact(s.viewCount)} views'),
                    if (s.downloadCount > 0)
                      _MetaBit(
                          icon: Icons.download_outlined,
                          text: '${_compact(s.downloadCount)} downloads'),
                    _MetaBit(
                      icon: Icons.event_outlined,
                      text: updated
                          ? 'Updated ${_date(r.updatedAt)}'
                          : _date(s.publishedAt),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    if (onFiles != null)
                      FilledButton.icon(
                        onPressed: onFiles,
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.accent,
                          foregroundColor: Colors.black,
                          padding: const EdgeInsets.symmetric(
                              horizontal: 14, vertical: 9),
                          textStyle: const TextStyle(
                              fontSize: 12, fontWeight: FontWeight.w700),
                        ),
                        icon: const Icon(Icons.download, size: 15),
                        label: Text('Files ($extras)'),
                      ),
                    if ((r.sourceUrl ?? '').isNotEmpty)
                      OutlinedButton.icon(
                        onPressed: () async {
                          final uri = Uri.tryParse(r.sourceUrl!);
                          if (uri != null) {
                            await launchUrl(uri,
                                mode: LaunchMode.externalApplication);
                          }
                        },
                        style: OutlinedButton.styleFrom(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 12, vertical: 9),
                          textStyle: const TextStyle(fontSize: 12),
                        ),
                        icon: const Icon(Icons.open_in_new, size: 14),
                        label: const Text('View the original'),
                      ),
                    OutlinedButton.icon(
                      onPressed: onShare,
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 12, vertical: 9),
                        textStyle: const TextStyle(fontSize: 12),
                      ),
                      icon: const Icon(Icons.ios_share, size: 14),
                      label: const Text('Share'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _MetaBit extends StatelessWidget {
  const _MetaBit({required this.icon, required this.text});
  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 12, color: AppColors.ink5),
        const SizedBox(width: 4),
        Text(text,
            style: const TextStyle(
                fontSize: 10.5,
                fontWeight: FontWeight.w600,
                color: AppColors.ink5)),
      ],
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.child, this.hint});
  final String title;
  final String? hint;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 22, 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(title,
                    style: const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.w800,
                        letterSpacing: -0.3,
                        color: AppColors.text)),
              ),
              if (hint != null)
                Text(hint!,
                    style:
                        const TextStyle(fontSize: 10.5, color: AppColors.dim)),
            ],
          ),
          const SizedBox(height: 9),
          child,
        ],
      ),
    );
  }
}

class _EmptyPanel extends StatelessWidget {
  const _EmptyPanel({
    required this.icon,
    required this.title,
    required this.message,
    this.action,
  });
  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.accent.withValues(alpha: .4)),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 22, color: AppColors.accent),
          const SizedBox(height: 8),
          Text(title,
              style:
                  const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 5),
          Text(message,
              style: const TextStyle(
                  fontSize: 12.5, height: 1.5, color: AppColors.dim)),
          if (action != null) ...[
            const SizedBox(height: 12),
            action!,
          ],
        ],
      ),
    );
  }
}

class _Gallery extends StatelessWidget {
  const _Gallery({required this.images, required this.onOpen});
  final List<Map<String, dynamic>> images;
  final ValueChanged<int> onOpen;

  @override
  Widget build(BuildContext context) {
    if (images.length == 1) {
      return GestureDetector(
        onTap: () => onOpen(0),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: AspectRatio(
            aspectRatio: 4 / 3,
            child: _GalleryImage(media: images.first, fit: BoxFit.cover),
          ),
        ),
      );
    }
    return GridView.builder(
      shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 2,
        crossAxisSpacing: 8,
        mainAxisSpacing: 8,
        childAspectRatio: 4 / 3,
      ),
      itemCount: images.length,
      itemBuilder: (_, i) => GestureDetector(
        onTap: () => onOpen(i),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: _GalleryImage(media: images[i], fit: BoxFit.cover),
        ),
      ),
    );
  }
}

class _GalleryImage extends StatelessWidget {
  const _GalleryImage({required this.media, required this.fit});
  final Map<String, dynamic> media;
  final BoxFit fit;

  @override
  Widget build(BuildContext context) {
    final url = _absUrl(_url(media));
    return Container(
      color: AppColors.surfaceRaised,
      child: Image.network(
        url,
        fit: fit,
        errorBuilder: (_, __, ___) => const Center(
          child: Icon(Icons.image_not_supported_outlined,
              size: 26, color: AppColors.dim),
        ),
        loadingBuilder: (context, child, progress) => progress == null
            ? child
            : const Center(
                child: SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              ),
      ),
    );
  }
}

class _LightboxPage extends StatefulWidget {
  const _LightboxPage({
    required this.images,
    required this.initialIndex,
    required this.onDownload,
  });
  final List<Map<String, dynamic>> images;
  final int initialIndex;
  final VoidCallback onDownload;

  @override
  State<_LightboxPage> createState() => _LightboxPageState();
}

class _LightboxPageState extends State<_LightboxPage> {
  late final PageController _pages =
      PageController(initialPage: widget.initialIndex);
  late int _index = widget.initialIndex;

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.images[_index];
    return Scaffold(
      backgroundColor: Colors.black,
      body: SafeArea(
        child: Stack(
          children: [
            PageView.builder(
              controller: _pages,
              itemCount: widget.images.length,
              onPageChanged: (i) => setState(() => _index = i),
              itemBuilder: (_, i) => InteractiveViewer(
                minScale: 1,
                maxScale: 4,
                child: Center(
                  child: Image.network(
                    _absUrl(_url(widget.images[i])),
                    fit: BoxFit.contain,
                    errorBuilder: (_, __, ___) => const Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.image_not_supported_outlined,
                            size: 30, color: Colors.white54),
                        SizedBox(height: 8),
                        Text('This image did not load',
                            style: TextStyle(color: Colors.white70)),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            Positioned(
              top: 6,
              right: 6,
              child: IconButton(
                tooltip: 'Close',
                onPressed: () => Navigator.pop(context),
                icon: const Icon(Icons.close, color: Colors.white),
              ),
            ),
            if (widget.images.length > 1) ...[
              Positioned(
                left: 2,
                top: 0,
                bottom: 0,
                child: Center(
                  child: IconButton(
                    tooltip: 'Previous image',
                    onPressed: () {
                      final i = (_index - 1 + widget.images.length) %
                          widget.images.length;
                      _pages.animateToPage(i,
                          duration: const Duration(milliseconds: 220),
                          curve: Curves.easeOut);
                    },
                    icon: const Icon(Icons.chevron_left,
                        size: 30, color: Colors.white),
                  ),
                ),
              ),
              Positioned(
                right: 2,
                top: 0,
                bottom: 0,
                child: Center(
                  child: IconButton(
                    tooltip: 'Next image',
                    onPressed: () {
                      final i = (_index + 1) % widget.images.length;
                      _pages.animateToPage(i,
                          duration: const Duration(milliseconds: 220),
                          curve: Curves.easeOut);
                    },
                    icon: const Icon(Icons.chevron_right,
                        size: 30, color: Colors.white),
                  ),
                ),
              ),
            ],
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: Container(
                padding: const EdgeInsets.fromLTRB(16, 10, 12, 12),
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [Colors.transparent, Colors.black87],
                  ),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        widget.images.length > 1
                            ? '${_index + 1} / ${widget.images.length}'
                            : _mediaTitle(item, 'Image'),
                        style: const TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w600,
                            color: Colors.white),
                      ),
                    ),
                    FilledButton.icon(
                      onPressed: () {
                        widget.onDownload();
                        _downloadAndOpen(
                          context,
                          _url(item) ?? '',
                          _mediaTitle(item, 'image.jpg'),
                        );
                      },
                      style: FilledButton.styleFrom(
                        backgroundColor: AppColors.accent,
                        foregroundColor: Colors.black,
                        padding: const EdgeInsets.symmetric(
                            horizontal: 12, vertical: 8),
                      ),
                      icon: const Icon(Icons.download, size: 14),
                      label: const Text('Download',
                          style: TextStyle(fontSize: 12)),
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

class _VideoBlock extends StatefulWidget {
  const _VideoBlock({required this.media, required this.onDownload});
  final Map<String, dynamic> media;
  final VoidCallback onDownload;

  @override
  State<_VideoBlock> createState() => _VideoBlockState();
}

class _VideoBlockState extends State<_VideoBlock> {
  VideoPlayerController? _controller;
  bool _ready = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final url = _url(widget.media);
    if (url == null) return;
    final c = VideoPlayerController.networkUrl(Uri.parse(_absUrl(url)));
    _controller = c;
    c.initialize().then((_) {
      if (!mounted) return;
      setState(() => _ready = true);
    }).catchError((e) {
      if (mounted) setState(() => _error = '$e');
    });
  }

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.media;
    final caption = (m['caption'] as String?)?.trim();
    final title = (caption != null && caption.isNotEmpty) ? caption : 'Video';
    final url = _url(m);
    final tg = _telegram(m);
    return _Section(
      title: title,
      hint: url == null ? null : _mediaLabel('video'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (url == null)
            _TelegramCard(
                media: m, fallback: 'Video', action: 'Watch on Telegram')
          else
            ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: AspectRatio(
                aspectRatio: _ready
                    ? (_controller!.value.aspectRatio == 0
                        ? 16 / 9
                        : _controller!.value.aspectRatio)
                    : 16 / 9,
                child: _error != null
                    ? Container(
                        color: Colors.black,
                        alignment: Alignment.center,
                        child: Text('This video could not play here',
                            style:
                                TextStyle(fontSize: 12, color: Colors.white70)),
                      )
                    : !_ready
                        ? Container(
                            color: Colors.black,
                            alignment: Alignment.center,
                            child: const SizedBox(
                              width: 24,
                              height: 24,
                              child: CircularProgressIndicator(
                                  strokeWidth: 2, color: Colors.white),
                            ),
                          )
                        : Stack(
                            alignment: Alignment.center,
                            children: [
                              VideoPlayer(_controller!),
                              GestureDetector(
                                onTap: () {
                                  setState(() {
                                    _controller!.value.isPlaying
                                        ? _controller!.pause()
                                        : _controller!.play();
                                  });
                                },
                                child: AnimatedOpacity(
                                  opacity: _controller!.value.isPlaying ? 0 : 1,
                                  duration: const Duration(milliseconds: 160),
                                  child: Container(
                                    width: 54,
                                    height: 54,
                                    decoration: const BoxDecoration(
                                      color: Colors.black54,
                                      shape: BoxShape.circle,
                                    ),
                                    child: const Icon(Icons.play_arrow,
                                        size: 30, color: Colors.white),
                                  ),
                                ),
                              ),
                              Positioned(
                                left: 0,
                                right: 0,
                                bottom: 0,
                                child: VideoProgressIndicator(
                                  _controller!,
                                  allowScrubbing: true,
                                  colors: const VideoProgressColors(
                                    playedColor: AppColors.accent,
                                    bufferedColor: Colors.white24,
                                    backgroundColor: Colors.white12,
                                  ),
                                ),
                              ),
                            ],
                          ),
              ),
            ),
          const SizedBox(height: 8),
          Row(
            children: [
              if (url != null)
                TextButton.icon(
                  onPressed: () {
                    widget.onDownload();
                    _downloadAndOpen(
                      context,
                      url,
                      _mediaTitle(m, 'video.mp4'),
                    );
                  },
                  icon: const Icon(Icons.download, size: 14),
                  label:
                      const Text('Download', style: TextStyle(fontSize: 11.5)),
                ),
              if (url == null && tg != null)
                TextButton.icon(
                  onPressed: () async {
                    final uri = Uri.tryParse(tg);
                    if (uri != null) {
                      await launchUrl(uri,
                          mode: LaunchMode.externalApplication);
                    }
                  },
                  icon: const Icon(Icons.send, size: 14),
                  label: const Text('Open in Telegram',
                      style: TextStyle(fontSize: 11.5)),
                ),
              const Spacer(),
              Text(
                _sizeLabel(m),
                style: const TextStyle(fontSize: 10.5, color: AppColors.dim),
              ),
            ],
          ),
          if (caption != null && caption.isNotEmpty && caption != title) ...[
            Text(caption,
                style: const TextStyle(
                    fontSize: 11.5, height: 1.5, color: AppColors.dim)),
          ],
        ],
      ),
    );
  }
}

class _AudioBlock extends StatefulWidget {
  const _AudioBlock({required this.media, required this.onDownload});
  final Map<String, dynamic> media;
  final VoidCallback onDownload;

  @override
  State<_AudioBlock> createState() => _AudioBlockState();
}

class _AudioBlockState extends State<_AudioBlock> {
  final _player = AudioPlayer();
  Duration _duration = Duration.zero;
  Duration _position = Duration.zero;
  bool _playing = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final url = _url(widget.media);
    if (url == null) return;
    _player.setUrl(_absUrl(url)).then((d) {
      if (!mounted) return;
      setState(() => _duration = d ?? Duration.zero);
    }).catchError((e) {
      if (mounted) setState(() => _error = '$e');
    });
    _player.positionStream.listen((p) {
      if (mounted) setState(() => _position = p);
    });
    _player.durationStream.listen((d) {
      if (mounted && d != null) setState(() => _duration = d);
    });
    _player.playerStateStream.listen((s) {
      if (mounted) setState(() => _playing = s.playing);
    });
  }

  @override
  void dispose() {
    _player.dispose();
    super.dispose();
  }

  String _clock(Duration d) {
    final m = d.inMinutes;
    final s = d.inSeconds.remainder(60);
    return '$m:${s.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.media;
    final title = _mediaTitle(m, 'Recording');
    final url = _url(m);
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: _panelDecoration,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.headphones_outlined,
                  size: 16, color: AppColors.accent),
              const SizedBox(width: 8),
              Expanded(
                child: Text(title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 12.5, fontWeight: FontWeight.w600)),
              ),
              if (url != null)
                TextButton(
                  onPressed: () {
                    widget.onDownload();
                    _downloadAndOpen(context, url, _mediaTitle(m, 'audio.mp3'));
                  },
                  child: const Text('Download', style: TextStyle(fontSize: 11)),
                ),
            ],
          ),
          if (url == null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: _TelegramCard(
                  media: m,
                  fallback: 'Recording',
                  action: 'Listen on Telegram'),
            )
          else if (_error != null)
            const Padding(
              padding: EdgeInsets.only(top: 6),
              child: Text('This recording could not play here',
                  style: TextStyle(fontSize: 11.5, color: AppColors.dim)),
            )
          else ...[
            Row(
              children: [
                IconButton(
                  onPressed: () => _playing ? _player.pause() : _player.play(),
                  icon: Icon(_playing ? Icons.pause_circle : Icons.play_circle,
                      size: 32, color: AppColors.accent),
                ),
                Expanded(
                  child: Slider(
                    value: _position.inMilliseconds
                        .clamp(0, _duration.inMilliseconds)
                        .toDouble(),
                    max: _duration.inMilliseconds > 0
                        ? _duration.inMilliseconds.toDouble()
                        : 1,
                    onChanged: (v) =>
                        _player.seek(Duration(milliseconds: v.round())),
                  ),
                ),
                Text(
                  '${_clock(_position)} / ${_clock(_duration)}',
                  style: const TextStyle(fontSize: 10, color: AppColors.dim),
                ),
              ],
            ),
            if (_sizeLabel(m).isNotEmpty)
              Text(_sizeLabel(m),
                  style: const TextStyle(fontSize: 10, color: AppColors.dim)),
          ],
        ],
      ),
    );
  }
}

class _PdfBlock extends StatelessWidget {
  const _PdfBlock({required this.media, required this.onDownload});
  final Map<String, dynamic> media;
  final VoidCallback onDownload;

  @override
  Widget build(BuildContext context) {
    final m = media;
    final url = _url(m);
    final title = _mediaTitle(m, 'Document');
    final cap = (m['caption'] as String?)?.trim();
    final meta = [
      'PDF',
      if (_sizeLabel(m).isNotEmpty) _sizeLabel(m),
      if (cap != null && cap.isNotEmpty && cap != title) cap,
    ].join(' · ');
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.all(12),
      decoration: _panelDecoration,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.picture_as_pdf_outlined,
                  size: 18, color: AppColors.accent),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                            fontSize: 12.5, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 2),
                    Text(meta,
                        style: const TextStyle(
                            fontSize: 10, color: AppColors.dim)),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 8),
          if (url != null)
            Wrap(
              spacing: 4,
              runSpacing: 4,
              children: [
                FilledButton.icon(
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute(
                      builder: (_) => _PdfViewerScreen(url: url, title: title),
                    ),
                  ),
                  style: FilledButton.styleFrom(
                    backgroundColor: AppColors.accent,
                    foregroundColor: Colors.black,
                    padding:
                        const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                    textStyle: const TextStyle(fontSize: 11),
                  ),
                  icon: const Icon(Icons.menu_book_outlined, size: 14),
                  label: const Text('Read here'),
                ),
                OutlinedButton.icon(
                  onPressed: () async {
                    final uri = Uri.tryParse(_absUrl(url));
                    if (uri != null) {
                      await launchUrl(uri,
                          mode: LaunchMode.externalApplication);
                    }
                  },
                  style: OutlinedButton.styleFrom(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                    textStyle: const TextStyle(fontSize: 11),
                  ),
                  icon: const Icon(Icons.open_in_new, size: 13),
                  label: const Text('Tab'),
                ),
                OutlinedButton.icon(
                  onPressed: () {
                    onDownload();
                    _downloadAndOpen(
                        context, url, _mediaTitle(m, 'document.pdf'));
                  },
                  style: OutlinedButton.styleFrom(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                    textStyle: const TextStyle(fontSize: 11),
                  ),
                  icon: const Icon(Icons.download, size: 13),
                  label: const Text('Save'),
                ),
              ],
            )
          else if (_telegram(m) != null)
            OutlinedButton.icon(
              onPressed: () async {
                final uri = Uri.tryParse(_telegram(m)!);
                if (uri != null) {
                  await launchUrl(uri, mode: LaunchMode.externalApplication);
                }
              },
              style: OutlinedButton.styleFrom(
                padding:
                    const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                textStyle: const TextStyle(fontSize: 11),
              ),
              icon: const Icon(Icons.send, size: 13),
              label: const Text('Open in Telegram'),
            ),
        ],
      ),
    );
  }
}

class _PdfViewerScreen extends StatefulWidget {
  const _PdfViewerScreen({required this.url, required this.title});
  final String url;
  final String title;

  @override
  State<_PdfViewerScreen> createState() => _PdfViewerScreenState();
}

class _PdfViewerScreenState extends State<_PdfViewerScreen> {
  File? _file;
  double _progress = 0;
  String? _error;
  int _page = 1;
  int _pages = 0;

  @override
  void initState() {
    super.initState();
    _fetch();
  }

  Future<void> _fetch() async {
    try {
      final dir = await getTemporaryDirectory();
      final safe = widget.title.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      final file = File('${dir.path}/$safe.pdf');
      if (await file.exists() && await file.length() > 0) {
        if (mounted) setState(() => _file = file);
        return;
      }
      final res = await http.get(Uri.parse(_absUrl(widget.url)));
      if (res.statusCode >= 400) {
        throw 'Download failed (${res.statusCode})';
      }
      await file.writeAsBytes(res.bodyBytes);
      if (mounted) {
        setState(() {
          _file = file;
          _progress = 1;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 15)),
        actions: [
          if (_pages > 0)
            Center(
              child: Padding(
                padding: const EdgeInsets.only(right: 12),
                child: Text('$_page / $_pages',
                    style:
                        const TextStyle(fontSize: 11.5, color: AppColors.dim)),
              ),
            ),
          IconButton(
            tooltip: 'Save',
            onPressed: () {
              if (_file != null) OpenFilex.open(_file!.path);
            },
            icon: const Icon(Icons.download_outlined, size: 20),
          ),
        ],
      ),
      body: _error != null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text('This document could not open here.\n$_error',
                    textAlign: TextAlign.center,
                    style: const TextStyle(
                        fontSize: 12.5, height: 1.5, color: AppColors.dim)),
              ),
            )
          : _file == null
              ? Center(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const CircularProgressIndicator(),
                      const SizedBox(height: 12),
                      Text(
                          'Loading the document… ${(_progress * 100).round()}%',
                          style: const TextStyle(
                              fontSize: 11.5, color: AppColors.dim)),
                    ],
                  ),
                )
              : PDFView(
                  filePath: _file!.path,
                  enableSwipe: true,
                  swipeHorizontal: false,
                  autoSpacing: true,
                  pageFling: true,
                  backgroundColor: AppColors.bg,
                  onRender: (pages) => setState(() => _pages = pages ?? 0),
                  onPageChanged: (page, total) => setState(() {
                    _page = (page ?? 0) + 1;
                    _pages = total ?? _pages;
                  }),
                  onError: (e) => setState(() => _error = '$e'),
                ),
    );
  }
}

class _TelegramCard extends StatelessWidget {
  const _TelegramCard({
    required this.media,
    required this.fallback,
    required this.action,
  });
  final Map<String, dynamic> media;
  final String fallback;
  final String action;

  @override
  Widget build(BuildContext context) {
    final tg = _telegram(media);
    final title = _mediaTitle(media, fallback);
    final meta = _sizeLabel(media);
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: AppColors.surfaceSunk,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: AppColors.border),
      ),
      child: Row(
        children: [
          Icon(_mediaIcon(_kind(media)), size: 20, color: AppColors.accent),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 12, fontWeight: FontWeight.w600)),
                Text(
                  meta.isEmpty
                      ? 'Delivered by the bot'
                      : '$meta · Delivered by the bot',
                  style: const TextStyle(fontSize: 10, color: AppColors.dim),
                ),
              ],
            ),
          ),
          if (tg != null)
            TextButton(
              onPressed: () async {
                final uri = Uri.tryParse(tg);
                if (uri != null) {
                  await launchUrl(uri, mode: LaunchMode.externalApplication);
                }
              },
              child: Text(action, style: const TextStyle(fontSize: 10.5)),
            )
          else
            const Text('Not available to play here',
                style: TextStyle(fontSize: 10, color: AppColors.dim)),
        ],
      ),
    );
  }
}

class _FileRow extends StatelessWidget {
  const _FileRow({required this.media});
  final Map<String, dynamic> media;

  @override
  Widget build(BuildContext context) {
    final m = media;
    final kind = _kind(m);
    final url = _url(m);
    final tg = _telegram(m);
    final title = _mediaTitle(m, _mediaLabel(kind));
    final cap = (m['caption'] as String?)?.trim();
    final meta = [
      _mediaLabel(kind),
      if (_sizeLabel(m).isNotEmpty) _sizeLabel(m),
      if (cap != null && cap.isNotEmpty && cap != title) cap,
    ].join(' · ');
    final remote = url == null;
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        children: [
          Icon(_mediaIcon(kind), size: 15, color: AppColors.accent),
          const SizedBox(width: 9),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 12, fontWeight: FontWeight.w600)),
                Text(meta,
                    style: const TextStyle(fontSize: 10, color: AppColors.dim)),
              ],
            ),
          ),
          TextButton(
            onPressed: remote
                ? (tg == null
                    ? null
                    : () async {
                        final uri = Uri.tryParse(tg);
                        if (uri != null) {
                          await launchUrl(uri,
                              mode: LaunchMode.externalApplication);
                        }
                      })
                : () => _downloadAndOpen(context, url, _mediaTitle(m, 'file')),
            child: Text(remote ? 'Open in Telegram' : 'Download',
                style: const TextStyle(fontSize: 10.5)),
          ),
        ],
      ),
    );
  }
}

class _LinkRow extends StatelessWidget {
  const _LinkRow({required this.media});
  final Map<String, dynamic> media;

  @override
  Widget build(BuildContext context) {
    final m = media;
    final url = _url(m);
    final cap = (m['caption'] as String?)?.trim();
    String host = 'External link';
    if (url != null) {
      final parsed = Uri.tryParse(url);
      if (parsed != null && parsed.host.isNotEmpty) host = parsed.host;
    }
    return ListTile(
      dense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      leading: const Icon(Icons.link, size: 17, color: AppColors.accent),
      title: Text(_mediaTitle(m, host),
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
      subtitle: Text(cap?.isNotEmpty == true ? cap! : 'External link',
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: const TextStyle(fontSize: 10, color: AppColors.dim)),
      trailing: const Icon(Icons.chevron_right, size: 16, color: AppColors.dim),
      onTap: url == null
          ? null
          : () async {
              final uri = Uri.tryParse(_absUrl(url));
              if (uri != null) {
                await launchUrl(uri, mode: LaunchMode.externalApplication);
              }
            },
    );
  }
}

class _FactsPanel extends StatelessWidget {
  const _FactsPanel({
    required this.r,
    required this.updated,
    required this.onTag,
  });
  final ResourceDetail r;
  final bool updated;
  final void Function(String tag) onTag;

  @override
  Widget build(BuildContext context) {
    final s = r.summary;
    final rows = <(String, Widget)>[];
    void add(String label, String value, {VoidCallback? onTap}) {
      if (value.trim().isEmpty) return;
      rows.add((
        label,
        GestureDetector(
          onTap: onTap,
          child: Text(value,
              style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: onTap == null ? AppColors.ink2 : AppColors.accent)),
        )
      ));
    }

    add('Type', s.typeLabel);
    if (s.category != null) {
      add('Category', '${s.category!['name'] ?? ''}', onTap: () {
        Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => ResourcesScreen(
            initialCategory: s.category!['slug'] as String?,
            initialCategoryName: s.category!['name'] as String?,
          ),
        ));
      });
    }
    if (s.organization != null) {
      add('Publisher', '${s.organization!['name'] ?? ''}', onTap: () {
        final slug = s.organization!['slug'] as String?;
        if (slug != null) Navigator.pushNamed(context, '/publishers/$slug');
      });
    }
    if (s.lecturer != null) {
      add('Author', '${s.lecturer!['name'] ?? ''}', onTap: () {
        final slug = s.lecturer!['slug'] as String?;
        if (slug != null) Navigator.pushNamed(context, '/lecturers/$slug');
      });
    }
    if (s.type == 'book') {
      add('Author', s.bookAuthor ?? '');
      add('Publisher', s.bookPublisher ?? '');
      add('Edition', s.bookEdition ?? '');
      add('Year', s.bookYear?.toString() ?? '');
      add('ISBN', s.bookIsbn ?? '');
    } else {
      add('Reading time', '${s.readMinutes} min');
    }
    if (s.yearOfStudy != null) add('Study year', 'Year ${s.yearOfStudy}');
    if ((s.courseCode ?? '').isNotEmpty) add('Course', s.courseCode!);
    add('Published', _date(s.publishedAt));
    if (updated) add('Updated', _date(r.updatedAt));
    if (r.media.isNotEmpty) add('Attached', _plural(r.media.length, 'file'));

    return Container(
      padding: const EdgeInsets.all(14),
      decoration: _panelDecoration,
      child: Column(
        children: [
          for (var i = 0; i < rows.length; i++) ...[
            if (i > 0) const Divider(height: 18, color: AppColors.border),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 92,
                  child: Text(rows[i].$1,
                      style: const TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          letterSpacing: .3,
                          color: AppColors.dim)),
                ),
                Expanded(child: rows[i].$2),
              ],
            ),
          ],
          if (s.tags.isNotEmpty) ...[
            const Divider(height: 18, color: AppColors.border),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const SizedBox(
                  width: 92,
                  child: Text('Tags',
                      style: TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          letterSpacing: .3,
                          color: AppColors.dim)),
                ),
                Expanded(
                  child: Wrap(
                    spacing: 5,
                    runSpacing: 5,
                    children: [
                      for (final t in s.tags)
                        GestureDetector(
                          onTap: () => onTag(t),
                          child: Container(
                            padding: const EdgeInsets.symmetric(
                                horizontal: 7, vertical: 3),
                            decoration: BoxDecoration(
                              color: AppColors.surfaceRaised,
                              borderRadius: BorderRadius.circular(999),
                              border: Border.all(color: AppColors.border),
                            ),
                            child: Text(t,
                                style: const TextStyle(
                                    fontSize: 10, color: AppColors.ink3)),
                          ),
                        ),
                    ],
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

class _TocPanel extends StatelessWidget {
  const _TocPanel({required this.toc, required this.onTap});
  final List<({String text, int depth, String id})> toc;
  final void Function(String id) onTap;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(vertical: 6),
      decoration: _panelDecoration,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final h in toc)
            InkWell(
              onTap: () => onTap(h.id),
              child: Padding(
                padding: EdgeInsets.fromLTRB(h.depth > 1 ? 24 : 14, 6, 14, 6),
                child: Text(h.text,
                    style:
                        const TextStyle(fontSize: 12, color: AppColors.ink3)),
              ),
            ),
        ],
      ),
    );
  }
}

class _Body extends StatelessWidget {
  const _Body({required this.bodyMd, this.headingKeys});
  final String bodyMd;
  final Map<String, GlobalKey>? headingKeys;

  @override
  Widget build(BuildContext context) {
    final lines = bodyMd.split('\n');
    final blocks = <Widget>[];
    var inCode = false;
    for (final raw in lines) {
      final line = raw.trimRight();
      if (line.trim().startsWith('```')) {
        inCode = !inCode;
        continue;
      }
      if (inCode) {
        blocks.add(Container(
          width: double.infinity,
          margin: const EdgeInsets.symmetric(vertical: 4),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: AppColors.surfaceSunk,
            borderRadius: BorderRadius.circular(8),
          ),
          child: Text(line,
              style: const TextStyle(
                  fontFamily: 'Geist Mono',
                  fontSize: 11.5,
                  color: AppColors.ink3)),
        ));
        continue;
      }
      if (line.trim().isEmpty) {
        blocks.add(const SizedBox(height: 8));
        continue;
      }
      if (line.startsWith('### ')) {
        final t = line.substring(4).trim();
        blocks.add(_H(t, 15, key: headingKeys?[_slugId(_stripInline(t))]));
      } else if (line.startsWith('## ')) {
        final t = line.substring(3).trim();
        blocks.add(_H(t, 18, key: headingKeys?[_slugId(_stripInline(t))]));
      } else if (line.startsWith('# ')) {
        final t = line.substring(2).trim();
        blocks.add(_H(t, 21, key: headingKeys?[_slugId(_stripInline(t))]));
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        blocks.add(Padding(
          padding: const EdgeInsets.only(left: 6, bottom: 4),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('• ',
                  style: TextStyle(fontSize: 14, color: AppColors.accent)),
              Expanded(child: _mdInline(context, line.substring(2))),
            ],
          ),
        ));
      } else if (RegExp(r'^\d+\.\s').hasMatch(line)) {
        blocks.add(Padding(
          padding: const EdgeInsets.only(left: 6, bottom: 4),
          child: _mdInline(context, line),
        ));
      } else if (line.startsWith('> ')) {
        blocks.add(Container(
          margin: const EdgeInsets.symmetric(vertical: 5),
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
          decoration: const BoxDecoration(
            border: Border(left: BorderSide(color: AppColors.accent, width: 3)),
          ),
          child: _mdInline(context, line.substring(2)),
        ));
      } else {
        blocks.add(Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: _mdInline(context, line),
        ));
      }
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: blocks,
    );
  }
}

const _bodyStyle =
    TextStyle(fontSize: 13.5, height: 1.6, color: AppColors.ink3);

/// Inline markdown: bold, code and links (which open in the browser, like the
/// web's anchors). Everything else stays literal text.
Widget _mdInline(BuildContext context, String text, {TextStyle? style}) {
  final spans = <InlineSpan>[];
  final re = RegExp(r'(\*\*.+?\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))');
  var last = 0;
  for (final m in re.allMatches(text)) {
    if (m.start > last) {
      spans.add(TextSpan(text: text.substring(last, m.start)));
    }
    final tok = m.group(0)!;
    if (tok.startsWith('**')) {
      spans.add(TextSpan(
        text: tok.substring(2, tok.length - 2),
        style: const TextStyle(fontWeight: FontWeight.w700),
      ));
    } else if (tok.startsWith('`')) {
      spans.add(TextSpan(
        text: tok.substring(1, tok.length - 1),
        style: const TextStyle(
          fontFamily: 'Geist Mono',
          fontSize: 12,
          color: AppColors.accent,
        ),
      ));
    } else {
      final mm = RegExp(r'\[([^\]]+)\]\(([^)]+)\)').firstMatch(tok);
      if (mm != null) {
        final target = mm.group(2)!;
        spans.add(TextSpan(
          text: mm.group(1),
          style: const TextStyle(
            color: AppColors.accent,
            decoration: TextDecoration.underline,
            decorationColor: AppColors.accent,
          ),
          recognizer: TapGestureRecognizer()
            ..onTap = () async {
              final uri = Uri.tryParse(_absUrl(target));
              if (uri != null) {
                await launchUrl(uri, mode: LaunchMode.externalApplication);
              }
            },
        ));
      }
    }
    last = m.end;
  }
  if (last < text.length) {
    spans.add(TextSpan(text: text.substring(last)));
  }
  return Text.rich(TextSpan(children: spans), style: style ?? _bodyStyle);
}

class _H extends StatelessWidget {
  const _H(this.text, this.size, {super.key});
  final String text;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 14, bottom: 6),
      child: Text(_stripInline(text),
          style: TextStyle(
              fontSize: size,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.3,
              color: AppColors.text)),
    );
  }
}
