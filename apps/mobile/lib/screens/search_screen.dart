import 'dart:async';

import 'package:flutter/material.dart';
import 'package:speech_to_text/speech_to_text.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// Global search, mirroring the web's five tabs: Everything, Courses,
/// Resources, People and Channels. Trending chips sit under an empty box.
class SearchScreen extends StatefulWidget {
  const SearchScreen({super.key});

  @override
  State<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends State<SearchScreen> {
  final _controller = TextEditingController();
  final _focus = FocusNode();
  final _scroll = ScrollController();
  Timer? _debounce;
  String _kind = 'all';
  String _query = '';
  String _sort = 'relevance';
  SearchResult? _data;
  bool _loading = false;
  bool _moreBusy = false;
  String? _error;
  List<String> _trending = const [];
  final SpeechToText _speech = SpeechToText();
  bool _listening = false;
  bool _voiceInit = false;
  String? _voiceNote;
  Timer? _voiceNoteTimer;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (!_scroll.hasClients) return;
      if (_scroll.position.pixels >= _scroll.position.maxScrollExtent - 420) {
        _loadMore();
      }
    });
    Api.trendingSearches().then((rows) {
      if (mounted) setState(() => _trending = rows);
    }).catchError((_) {
      // Trending chips are decoration; an empty row is fine.
    });
  }

  bool _argsRead = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_argsRead) return;
    _argsRead = true;
    final args = ModalRoute.of(context)?.settings.arguments;
    if (args is Map && args['q'] is String) {
      final q = args['q'] as String;
      if (q.trim().isNotEmpty) {
        _controller.text = q;
        _run(q.trim(), _kind);
      }
    }
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _voiceNoteTimer?.cancel();
    _speech.cancel();
    _controller.dispose();
    _focus.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _flashVoiceNote(String message) {
    _voiceNoteTimer?.cancel();
    if (!mounted) return;
    setState(() => _voiceNote = message);
    _voiceNoteTimer = Timer(const Duration(seconds: 3), () {
      if (mounted) setState(() => _voiceNote = null);
    });
  }

  /// Dictate a query. The web uses the browser's SpeechRecognition, which only
  /// exists in Chrome/Edge; here the platform recogniser does the same job and
  /// devices without one get a short explanation instead of a dead button.
  Future<void> _toggleVoice() async {
    if (_listening) {
      await _speech.stop();
      if (mounted) setState(() => _listening = false);
      return;
    }
    if (!_voiceInit) {
      final ok = await _speech.initialize(
        onStatus: (status) {
          if (!mounted) return;
          if (status == 'done' || status == 'notListening') {
            setState(() => _listening = false);
          }
        },
        onError: (_) {
          if (!mounted) return;
          setState(() => _listening = false);
          _flashVoiceNote('Voice search is unavailable on this device.');
        },
      );
      _voiceInit = ok;
      if (!ok) {
        _flashVoiceNote('Voice search is unavailable on this device.');
        return;
      }
    }
    setState(() {
      _listening = true;
      _voiceNote = null;
    });
    try {
      await _speech.listen(
        listenOptions: SpeechListenOptions(
          listenFor: const Duration(seconds: 30),
          pauseFor: const Duration(seconds: 4),
        ),
        onResult: (result) {
          final words = result.recognizedWords.trim();
          if (!mounted || words.isEmpty) return;
          _controller.text = words;
          _controller.selection = TextSelection.collapsed(offset: words.length);
          setState(() {});
          if (result.finalResult) {
            setState(() => _listening = false);
            _run(words, _kind);
          }
        },
      );
    } catch (_) {
      if (mounted) {
        setState(() => _listening = false);
        _flashVoiceNote('Voice search is unavailable on this device.');
      }
    }
  }

  void _onChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      _run(value.trim(), _kind);
    });
  }

  int get _loadedCount {
    final d = _data;
    if (d == null) return 0;
    switch (_kind) {
      case 'resources':
        return d.resources.length;
      case 'people':
        return d.lecturers.length;
      case 'channels':
        return d.organizations.length;
      default:
        return d.courses.length;
    }
  }

  bool get _hasMore => _data != null && _loadedCount < _data!.total;

  Future<void> _run(String query, String kind) async {
    if (query.isEmpty) {
      setState(() {
        _query = query;
        _kind = kind;
        _data = null;
        _loading = false;
        _moreBusy = false;
        _error = null;
      });
      return;
    }
    setState(() {
      _query = query;
      _kind = kind;
      _loading = true;
      _moreBusy = false;
      _error = null;
    });
    try {
      final data = await Api.search(query, type: kind);
      if (!mounted) return;
      setState(() {
        _data = data;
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

  /// Append the next page for the active tab. A late page from a previous query
  /// is dropped rather than mixed into the current results.
  Future<void> _loadMore() async {
    final d = _data;
    final query = _query;
    if (d == null || _moreBusy || _loading || query.isEmpty || !_hasMore) {
      return;
    }
    setState(() => _moreBusy = true);
    try {
      final more = await Api.search(
        query,
        type: _kind,
        offset: _loadedCount,
      );
      if (!mounted) return;
      final cur = _data;
      if (cur == null || cur.query != more.query || cur.type != more.type) {
        setState(() => _moreBusy = false);
        return;
      }
      setState(() {
        _data = SearchResult(
          query: cur.query,
          type: cur.type,
          total: more.total,
          courses: [...cur.courses, ...more.courses],
          lecturers: [...cur.lecturers, ...more.lecturers],
          organizations: [...cur.organizations, ...more.organizations],
          resources: [...cur.resources, ...more.resources],
          trending: cur.trending,
        );
        _moreBusy = false;
      });
    } catch (_) {
      if (mounted) setState(() => _moreBusy = false);
    }
  }

  /// Record that this result was opened, so ranking can learn which course a
  /// query actually leads to. Fire-and-forget.
  void _recordClick(String courseId) {
    final query = (_data?.query ?? _query).trim();
    if (query.length < 3) return;
    unawaited(Api.searchClick(query, courseId).catchError((_) {}));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            const SizedBox(height: 8),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 6, 10, 10),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _controller,
                      focusNode: _focus,
                      autofocus: true,
                      textInputAction: TextInputAction.search,
                      onChanged: _onChanged,
                      onSubmitted: (v) => _run(v.trim(), _kind),
                      style:
                          const TextStyle(fontSize: 15, color: AppColors.text),
                      decoration: InputDecoration(
                        hintText: 'Search courses, lecturers, tags…',
                        prefixIcon: const Icon(Icons.search,
                            size: 19, color: AppColors.dim),
                        suffixIcon: _controller.text.isEmpty
                            ? null
                            : IconButton(
                                icon: const Icon(Icons.close, size: 17),
                                onPressed: () {
                                  _controller.clear();
                                  _run('', _kind);
                                },
                              ),
                        contentPadding: const EdgeInsets.symmetric(
                            horizontal: 16, vertical: 13),
                      ),
                    ),
                  ),
                  IconButton(
                    tooltip: _listening ? 'Stop voice search' : 'Voice search',
                    onPressed: _toggleVoice,
                    color: _listening ? AppColors.accent : AppColors.ink3,
                    icon: Icon(
                      _listening ? Icons.stop_circle_outlined : Icons.mic_none,
                      size: 21,
                    ),
                  ),
                ],
              ),
            ),
            if (_listening || _voiceNote != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 16, 8),
                child: Text(
                  _listening ? 'Listening — speak now' : _voiceNote!,
                  style: TextStyle(
                    fontSize: 11.5,
                    color: _listening ? AppColors.accent : AppColors.dim,
                  ),
                ),
              ),
            if (_query.trim().length >= 3)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 2),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: GestureDetector(
                    onTap: () => Navigator.pushNamed(context, '/ask',
                        arguments: {'question': _query.trim()}),
                    child: Text.rich(
                      TextSpan(
                        text: 'Want an answer rather than a list? ',
                        style: const TextStyle(
                            fontSize: 12.5, color: AppColors.dim),
                        children: [
                          TextSpan(
                            text: 'Ask the assistant',
                            style: const TextStyle(
                              color: AppColors.accent,
                              fontWeight: FontWeight.w700,
                              decoration: TextDecoration.underline,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            if (_query.isNotEmpty)
              Align(
                alignment: Alignment.centerLeft,
                child: PillTabs(
                  items: const [
                    (value: 'all', label: 'Everything'),
                    (value: 'courses', label: 'Courses'),
                    (value: 'resources', label: 'Resources'),
                    (value: 'people', label: 'People'),
                    (value: 'channels', label: 'Channels'),
                  ],
                  value: _kind,
                  onChanged: (kind) => _run(_query, kind),
                ),
              ),
            const SizedBox(height: 6),
            Expanded(child: _body()),
          ],
        ),
      ),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return LoadError(message: _error!, onRetry: () => _run(_query, _kind));
    }
    if (_query.isEmpty) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 120),
        children: [
          if (_trending.isNotEmpty) ...[
            const Text(
              'Everyone is searching',
              style: TextStyle(
                  fontSize: 16,
                  fontWeight: FontWeight.w800,
                  color: AppColors.ink1),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 9,
              children: [
                for (final t in _trending)
                  GestureDetector(
                    onTap: () {
                      _controller.text = t;
                      _run(t, _kind);
                    },
                    child: Container(
                      padding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 9),
                      decoration: BoxDecoration(
                        color: AppColors.surfaceSunk,
                        border: Border.all(color: AppColors.border),
                        borderRadius: BorderRadius.circular(999),
                      ),
                      child: Text(t,
                          style: const TextStyle(
                              fontSize: 12.5, color: AppColors.ink3)),
                    ),
                  ),
              ],
            ),
          ],
          const SizedBox(height: 26),
          const Text(
            'Search everything',
            style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w800,
                color: AppColors.ink1),
          ),
          const SizedBox(height: 6),
          const Text(
            'One box finds courses, cheat-sheets, instructors and channels. A question with a few words in it belongs in Ask.',
            style:
                TextStyle(fontSize: 12.5, height: 1.55, color: AppColors.dim),
          ),
          const SizedBox(height: 14),
          OutlinedButton.icon(
            onPressed: () => Navigator.pushNamed(context, '/ask'),
            icon: const Icon(Icons.auto_awesome, size: 15),
            label: const Text('Ask the study assistant'),
          ),
        ],
      );
    }
    final data = _data;
    if (data == null || data.isEmpty) {
      return const StatusView(
        icon: Icons.search_off,
        title: 'No matches yet.',
        message: 'Try a broader word, or ask the assistant in a sentence.',
      );
    }
    final courses = [...data.courses];
    if (_sort == 'rating') {
      courses.sort((a, b) => b.ratingAvg.compareTo(a.ratingAvg));
    } else if (_sort == 'downloads') {
      courses.sort((a, b) => b.downloadCount.compareTo(a.downloadCount));
    } else if (_sort == 'a-z') {
      courses.sort(
          (a, b) => a.title.toLowerCase().compareTo(b.title.toLowerCase()));
    } else if (_sort == 'newest') {
      courses
          .sort((a, b) => (b.publishedAt ?? '').compareTo(a.publishedAt ?? ''));
    }
    return ListView(
      controller: _scroll,
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 126),
      children: [
        if (courses.length > 1)
          Row(
            children: [
              const Text('Sort',
                  style: TextStyle(fontSize: 11, color: AppColors.dim)),
              const SizedBox(width: 8),
              DropdownButtonHideUnderline(
                child: DropdownButton<String>(
                  value: _sort,
                  isDense: true,
                  dropdownColor: AppColors.surfaceRaised,
                  style: const TextStyle(fontSize: 12, color: AppColors.ink2),
                  items: const [
                    DropdownMenuItem(
                        value: 'relevance', child: Text('Best match')),
                    DropdownMenuItem(value: 'rating', child: Text('Top rated')),
                    DropdownMenuItem(
                        value: 'downloads', child: Text('Most downloaded')),
                    DropdownMenuItem(value: 'newest', child: Text('Newest')),
                    DropdownMenuItem(value: 'a-z', child: Text('A–Z')),
                  ],
                  onChanged: (v) => setState(() => _sort = v ?? 'relevance'),
                ),
              ),
            ],
          ),
        if (courses.isNotEmpty) ...[
          _ResultLabel('Courses', courses.length),
          for (final c in courses) ...[
            CourseRowTile(
              course: c,
              onTap: () {
                _recordClick(c.id);
                Navigator.pushNamed(context, '/courses/${c.slug}');
              },
            ),
            const DividerLine(indent: 0, endIndent: 0),
          ],
          const SizedBox(height: 8),
        ],
        if (data.resources.isNotEmpty) ...[
          _ResultLabel('Resources', data.resources.length),
          for (final r in data.resources) _ResourceHit(resource: r),
          const SizedBox(height: 8),
        ],
        if (data.lecturers.isNotEmpty) ...[
          _ResultLabel('People', data.lecturers.length),
          for (final l in data.lecturers)
            _EntityHit(
              kind: 'Person',
              name: l['name'] as String? ?? '',
              imageUrl: l['photoUrl'] as String?,
              onTap: () =>
                  Navigator.pushNamed(context, '/lecturers/${l['slug']}'),
            ),
          const SizedBox(height: 8),
        ],
        if (data.organizations.isNotEmpty) ...[
          _ResultLabel('Channels', data.organizations.length),
          for (final o in data.organizations)
            _EntityHit(
              kind: 'Channel',
              name: o['name'] as String? ?? '',
              imageUrl: o['logoUrl'] as String?,
              onTap: () =>
                  Navigator.pushNamed(context, '/organizations/${o['slug']}'),
            ),
        ],
        if (_hasMore || _moreBusy)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Center(
              child: _moreBusy
                  ? const SizedBox(
                      width: 22,
                      height: 22,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : TextButton(
                      onPressed: _loadMore,
                      child: Text(
                        'Load ${(data.total - _loadedCount).clamp(0, 20)} more'
                        ' · ${data.total - _loadedCount} left',
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
            ),
          )
        else if (_loadedCount > 0)
          Padding(
            padding: const EdgeInsets.only(top: 16),
            child: Center(
              child: Text(
                data.total == 1
                    ? 'The only match.'
                    : 'All ${data.total} matches shown.',
                style: const TextStyle(fontSize: 11, color: AppColors.dim),
              ),
            ),
          ),
      ],
    );
  }
}

class _ResultLabel extends StatelessWidget {
  const _ResultLabel(this.label, this.count);
  final String label;
  final int count;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 16, bottom: 4),
      child: Row(
        children: [
          Text(label,
              style: const TextStyle(
                  fontSize: 11,
                  fontWeight: FontWeight.w800,
                  letterSpacing: .9,
                  color: AppColors.accent)),
          const SizedBox(width: 6),
          Text('$count',
              style: const TextStyle(fontSize: 10.5, color: AppColors.dim)),
        ],
      ),
    );
  }
}

class _ResourceHit extends StatelessWidget {
  const _ResourceHit({required this.resource});
  final ResourceSummary resource;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: () => Navigator.pushNamed(context, '/resources/${resource.slug}'),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            CoverPlate(
              seed: resource.slug,
              imageUrl: resource.coverUrl,
              width: 48,
              height: 48,
              radius: 8,
              glyph: '📄',
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(resource.title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w700,
                          color: AppColors.ink1)),
                  const SizedBox(height: 3),
                  Text(
                    '${resource.typeLabel} · ${resource.readMinutes} min',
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
}

class _EntityHit extends StatelessWidget {
  const _EntityHit({
    required this.kind,
    required this.name,
    required this.imageUrl,
    required this.onTap,
  });

  final String kind, name;
  final String? imageUrl;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            CoverPlate(
              seed: name,
              imageUrl: imageUrl,
              width: 44,
              height: 44,
              radius: 22,
              glyph: kind == 'Channel' ? '🏛️' : '👤',
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Text(name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w700,
                      color: AppColors.ink1)),
            ),
            Text(kind,
                style: const TextStyle(fontSize: 10.5, color: AppColors.dim)),
            const Icon(Icons.chevron_right, size: 18, color: AppColors.dim),
          ],
        ),
      ),
    );
  }
}
