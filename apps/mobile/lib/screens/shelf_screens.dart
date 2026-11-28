import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// Book shelves — the website's `/books`.
///
/// Books are resources with `type=book`, so this is only the shelf index:
/// Psychology, Philosophy, Engineering, Computer science. Every shelf opens the
/// resource library filtered to its category, which keeps the same card, reader
/// and Premium gate as everything else.
class BooksScreen extends StatefulWidget {
  const BooksScreen({super.key});

  @override
  State<BooksScreen> createState() => _BooksScreenState();
}

class _BooksScreenState extends State<BooksScreen> {
  List<CategoryNode> _shelves = const [];
  CategoryNode? _root;
  bool _loading = true;
  bool _failed = false;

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
      final tree = await Api.categoryTree();
      final root = tree.where((c) => c.slug == 'books').firstOrNull;
      if (!mounted) return;
      setState(() {
        _root = root;
        _shelves = root?.children ?? const [];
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

  void _openShelf(CategoryNode shelf) {
    Navigator.pushNamed(context, '/resources', arguments: {
      'category': shelf.slug,
      'categoryName': shelf.name,
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.accent,
          backgroundColor: AppColors.surface,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 40),
            children: [
              SyncourseHeader(
                title: 'Books',
                showBack: Navigator.canPop(context),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('LIBRARY · BOOKS',
                        style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: AppColors.accent)),
                    const SizedBox(height: 4),
                    const Text('Books worth keeping',
                        style: TextStyle(
                            fontSize: 29,
                            fontWeight: FontWeight.w900,
                            letterSpacing: -1,
                            color: AppColors.text)),
                    const SizedBox(height: 7),
                    const Text(
                      'Psychology, philosophy, engineering and computer science titles with author, edition and ISBN on every page. Open-licensed and public-domain books are hosted here; anything else links to the publisher instead.',
                      style: TextStyle(
                          fontSize: 13, height: 1.55, color: AppColors.dim),
                    ),
                    if (_root != null) ...[
                      const SizedBox(height: 8),
                      Text(
                        '${_root!.resourceCount} books',
                        style: const TextStyle(
                            fontSize: 11.5, color: AppColors.dim),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 20),
              if (_loading)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 60),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_failed)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: LoadError(
                    message: 'We couldn\'t load the book shelves.',
                    onRetry: _load,
                  ),
                )
              else if (_shelves.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: StatusView(
                    icon: Icons.menu_book_outlined,
                    title: 'No books yet',
                    message:
                        'Books appear here once a title is uploaded with its author and edition. Only material we may distribute is hosted.',
                    actionLabel: 'Browse the whole library',
                    onAction: () => Navigator.pushNamed(context, '/resources'),
                  ),
                )
              else
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: LayoutBuilder(
                    builder: (context, constraints) {
                      final columns = constraints.maxWidth > 520 ? 3 : 2;
                      return GridView.builder(
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                          crossAxisCount: columns,
                          crossAxisSpacing: 10,
                          mainAxisSpacing: 10,
                          mainAxisExtent: 138,
                        ),
                        itemCount: _shelves.length,
                        itemBuilder: (_, i) => _ShelfCard(
                          shelf: _shelves[i],
                          onTap: () => _openShelf(_shelves[i]),
                        ),
                      );
                    },
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ShelfCard extends StatelessWidget {
  const _ShelfCard({required this.shelf, required this.onTap});
  final CategoryNode shelf;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surface,
          border: Border.all(color: AppColors.border),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(shelf.icon?.isNotEmpty == true ? shelf.icon! : '📖',
                style: const TextStyle(fontSize: 24)),
            const SizedBox(height: 6),
            Text(shelf.name,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w700,
                    color: AppColors.text)),
            const SizedBox(height: 3),
            Text('${shelf.resourceCount} titles',
                style: const TextStyle(fontSize: 11.5, color: AppColors.dim)),
            const Spacer(),
            const Row(
              children: [
                Text('Open shelf',
                    style: TextStyle(
                        fontSize: 10.5,
                        fontWeight: FontWeight.w700,
                        color: AppColors.accent)),
                SizedBox(width: 4),
                Icon(Icons.arrow_forward, size: 11, color: AppColors.accent),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Ethiopian study material — the website's `/ethiopian`.
///
/// A taxonomy, not a feed: Freshman → year, Engineering → department,
/// University. Each branch opens the resource library filtered to its category.
class EthiopianScreen extends StatefulWidget {
  const EthiopianScreen({super.key});

  @override
  State<EthiopianScreen> createState() => _EthiopianScreenState();
}

class _EthiopianScreenState extends State<EthiopianScreen> {
  List<CategoryNode> _branches = const [];
  CategoryNode? _root;
  bool _loading = true;
  bool _failed = false;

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
      final tree = await Api.categoryTree();
      final root = tree.where((c) => c.slug == 'ethiopian').firstOrNull;
      if (!mounted) return;
      setState(() {
        _root = root;
        _branches = root?.children ?? const [];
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

  void _open(CategoryNode node) {
    Navigator.pushNamed(context, '/resources', arguments: {
      'category': node.slug,
      'categoryName': node.name,
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: RefreshIndicator(
          onRefresh: _load,
          color: AppColors.accent,
          backgroundColor: AppColors.surface,
          child: ListView(
            padding: const EdgeInsets.only(bottom: 40),
            children: [
              SyncourseHeader(
                title: 'Ethiopian study material',
                showBack: Navigator.canPop(context),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('ETHIOPIAN · STUDY MATERIAL',
                        style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: AppColors.accent)),
                    const SizedBox(height: 4),
                    const Text('Notes, slides and exams by year',
                        style: TextStyle(
                            fontSize: 27,
                            fontWeight: FontWeight.w900,
                            letterSpacing: -0.9,
                            color: AppColors.text)),
                    const SizedBox(height: 7),
                    const Text(
                      'Freshman and engineering material grouped the way a student looks for it: year first, then department, then course. Every pack is cleaned before it is published, and only material we are allowed to share is hosted here.',
                      style: TextStyle(
                          fontSize: 13, height: 1.55, color: AppColors.dim),
                    ),
                    if (_root != null) ...[
                      const SizedBox(height: 8),
                      Text('${_root!.resourceCount} items',
                          style: const TextStyle(
                              fontSize: 11.5, color: AppColors.dim)),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 20),
              if (_loading)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 60),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_failed)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: LoadError(
                    message: 'We couldn\'t load the Ethiopian shelves.',
                    onRetry: _load,
                  ),
                )
              else if (_branches.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: StatusView(
                    icon: Icons.school_outlined,
                    title: 'The shelves are being filled',
                    message:
                        'Study material appears here as soon as it is uploaded, cleaned and approved. Check back, or ask in the community for a specific course.',
                    actionLabel: 'Browse the whole library',
                    onAction: () => Navigator.pushNamed(context, '/resources'),
                  ),
                )
              else
                for (final branch in _branches)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                    child: Container(
                      padding: const EdgeInsets.all(14),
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
                              Expanded(
                                child: Text(
                                  '${branch.icon?.isNotEmpty == true ? '${branch.icon} ' : ''}${branch.name}',
                                  style: const TextStyle(
                                      fontSize: 16,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.text),
                                ),
                              ),
                              GestureDetector(
                                onTap: () => _open(branch),
                                child: const Text('See all',
                                    style: TextStyle(
                                        fontSize: 11.5,
                                        color: AppColors.dim)),
                              ),
                            ],
                          ),
                          const SizedBox(height: 10),
                          if (branch.children.isEmpty)
                            const Text(
                              'Nothing published in this branch yet.',
                              style: TextStyle(
                                  fontSize: 12.5, color: AppColors.dim),
                            )
                          else
                            Wrap(
                              spacing: 7,
                              runSpacing: 7,
                              children: [
                                for (final child in branch.children)
                                  GestureDetector(
                                    onTap: () => _open(child),
                                    child: Container(
                                      padding: const EdgeInsets.symmetric(
                                          horizontal: 11, vertical: 7),
                                      decoration: BoxDecoration(
                                        color: AppColors.surfaceRaised,
                                        border:
                                            Border.all(color: AppColors.border),
                                        borderRadius:
                                            BorderRadius.circular(999),
                                      ),
                                      child: Text(
                                        '${child.icon?.isNotEmpty == true ? '${child.icon} ' : ''}${child.name}  ${child.resourceCount + child.courseCount}',
                                        style: const TextStyle(
                                            fontSize: 12,
                                            color: AppColors.text),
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
      ),
    );
  }
}
