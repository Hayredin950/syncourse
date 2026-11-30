import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';
import '../widgets/ui.dart';
import 'offline_player_screen.dart';

const _webApp = 'https://syncourse.pages.dev';

class LessonScreen extends StatefulWidget {
  const LessonScreen({super.key, required this.lessonId});

  final String lessonId;

  @override
  State<LessonScreen> createState() => _LessonScreenState();
}

class _LessonScreenState extends State<LessonScreen> {
  LessonDetail? _lesson;
  bool _loading = true;
  bool _failed = false;
  bool _completed = false;
  bool _marking = false;
  bool _videoFailed = false;
  bool _videoReady = false;

  /// Which variant is mid-flight, so the button can say "Sending…" the way the
  /// web's does instead of leaving the reader tapping a dead row.
  String? _sending;
  int _pct = 0;
  int _done = 0;
  int _total = 0;
  String _tab = 'watch';
  bool _autoplayNext = false;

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
      final l = await Api.lessonDetail(widget.lessonId);
      if (!mounted) return;
      setState(() {
        _lesson = l;
        _completed = l.watched;
        _loading = false;
      });
      if (l.courseSlug.isNotEmpty) {
        try {
          final p = await Api.courseProgress(l.courseSlug);
          if (!mounted) return;
          setState(() {
            _pct = (p['pct'] as num?)?.toInt() ?? 0;
            _done = (p['completed'] as num?)?.toInt() ?? 0;
            _total = (p['total'] as num?)?.toInt() ?? 0;
            final lessons = (p['lessons'] as List?) ?? [];
            final mine = lessons
                .whereType<Map>()
                .where((e) => e['id'] == widget.lessonId);
            if (mine.isNotEmpty) {
              _completed = mine.first['completed'] == true;
            }
          });
        } catch (_) {}
      }
      // The autoplay preference lives on the profile, so it is read once the
      // lesson is on screen. Signed-out readers keep the safe default (off).
      if (await Api.loadToken() != null) {
        try {
          final me = await Api.me();
          final setting = me.settings?['autoplayNext'];
          if (mounted && setting is bool) {
            setState(() => _autoplayNext = setting);
          }
        } catch (_) {}
      }
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
    }
  }

  void _toast(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(message)));
  }

  Future<bool> _requireAuth() async {
    if (await Api.loadToken() != null) return true;
    if (!mounted) return false;
    await Navigator.pushNamed(context, '/auth');
    return mounted && await Api.loadToken() != null;
  }

  Future<void> _openUrl(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!ok) _toast('Could not open $url');
  }

  Future<void> _toggleComplete() async {
    if (!await _requireAuth()) return;
    setState(() => _marking = true);
    try {
      final p = await Api.setLessonProgress(widget.lessonId, !_completed);
      if (!mounted) return;
      setState(() {
        _completed = !_completed;
        _pct = (p['pct'] as num?)?.toInt() ?? _pct;
        _done = (p['completed'] as num?)?.toInt() ?? _done;
        _total = (p['total'] as num?)?.toInt() ?? _total;
      });
      _toast(_completed ? 'Lesson complete ✓' : 'Marked as not complete');
    } catch (e) {
      _toast('$e');
    } finally {
      if (mounted) setState(() => _marking = false);
    }
  }

  Future<void> _markComplete() async {
    try {
      final p = await Api.setLessonProgress(widget.lessonId, true);
      if (!mounted) return;
      setState(() {
        _completed = true;
        _pct = (p['pct'] as num?)?.toInt() ?? _pct;
        _done = (p['completed'] as num?)?.toInt() ?? _done;
        _total = (p['total'] as num?)?.toInt() ?? _total;
      });
    } catch (_) {
      // Watching to the end still happened; a failed write must stay quiet.
    }
  }

  void _openLesson(String lessonId) {
    final slug = _lesson?.courseSlug ?? '';
    if (slug.isEmpty) return;
    Navigator.pushReplacementNamed(
      context,
      '/courses/$slug/lessons/$lessonId',
    );
  }

  Future<void> _play(LessonDetail l) async {
    if (!await _requireAuth()) return;
    try {
      final url = await Api.videoUrl(widget.lessonId);
      if (!mounted) return;
      setState(() => _videoReady = true);
      var ended = false;
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (routeContext) => OfflinePlayerScreen(
            title: l.title,
            path: null,
            remoteUrl: url,
            onEnded: () {
              ended = true;
              Navigator.of(routeContext).pop();
            },
          ),
        ),
      );
      if (!mounted || !ended) return;
      // Watching a lesson to the end is completion; don't make the reader press
      // a second button for the thing they just did.
      if (!_completed) await _markComplete();
      final next = l.nextLesson;
      if (mounted && _autoplayNext && next != null) {
        _openLesson(next.id);
      }
    } on ApiException catch (e) {
      if (mounted) {
        setState(() => _videoFailed = true);
        _toast(e.message);
      }
    } catch (e) {
      if (mounted) {
        setState(() => _videoFailed = true);
        _toast('$e');
      }
    }
  }

  Future<void> _downloadAttachment(LessonAttachment a) async {
    if (!await _requireAuth()) return;
    try {
      final r = await Api.lessonFileUrl(widget.lessonId, a.id);
      final url = r['url'] as String?;
      if (url == null) {
        _toast('No download URL for this file');
        return;
      }
      // The web hands the signed URL to the browser's downloader; on a phone
      // the honest equivalent is to keep the bytes and open them with the
      // system viewer. A browser tab would just stream the file and forget it.
      final name = (r['fileName'] as String?)?.trim();
      final title = name == null || name.isEmpty ? _attachmentTitle(a) : name;
      _toast('Downloading $title…');
      final dir = await () async {
        try {
          return await getDownloadsDirectory() ??
              await getApplicationDocumentsDirectory();
        } catch (_) {
          return getApplicationDocumentsDirectory();
        }
      }();
      final safe = title.replaceAll(RegExp(r'[^A-Za-z0-9._-]'), '_');
      final file = File('${dir.path}/$safe');
      final res = await http.get(Uri.parse(url));
      if (res.statusCode >= 400) {
        throw 'Download failed (${res.statusCode})';
      }
      await file.writeAsBytes(res.bodyBytes, flush: true);
      unawaited(Api.lessonDownload(widget.lessonId, title).catchError((_) {}));
      await OpenFilex.open(file.path);
    } catch (e) {
      _toast('Could not download the file: $e');
    }
  }

  Future<void> _sendToTelegram([String? label]) async {
    if (!await _requireAuth()) return;
    setState(() => _sending = label ?? '');
    try {
      final r = await Api.downloadToTelegram(widget.lessonId);
      final botUrl = r['botUrl'];
      if (botUrl is String && botUrl.isNotEmpty) {
        await _openUrl(botUrl);
      }
      _toast((r['message'] as String?) ?? 'Request sent');
    } catch (e) {
      _toast('$e');
    } finally {
      if (mounted) setState(() => _sending = null);
    }
  }

  Future<void> _copyLink() async {
    await Clipboard.setData(ClipboardData(
        text:
            '$_webApp/courses/${_lesson?.courseSlug}/lessons/${widget.lessonId}'));
    _toast('Lesson link copied');
  }

  void _explain(LessonDetail l) {
    Navigator.pushNamed(context, '/ask', arguments: {
      'course': l.courseSlug,
      'question': 'Explain this lesson: ${l.title}',
    });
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
    final l = _lesson;
    if (_failed || l == null) {
      return Scaffold(
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              const SyncourseHeader(title: 'Lesson', showBack: true),
              Expanded(
                child: StatusView(
                  icon: Icons.search_off,
                  title: 'This lesson did not load',
                  message:
                      'It may have moved, or the connection dropped on the way in.',
                  actionLabel: 'Try again',
                  onAction: _load,
                ),
              ),
            ],
          ),
        ),
      );
    }

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            SyncourseHeader(
              showBack: true,
              title: l.courseTitle.isEmpty ? 'Lesson' : l.courseTitle,
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          (l.sectionTitle == null
                                  ? ''
                                  : '${l.sectionTitle} — ') +
                              l.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 20,
                              height: 1.2,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -.4,
                              color: AppColors.text),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          '${l.durationText} · '
                          '${l.isPreview ? 'Preview' : (l.locked ? 'Premium' : 'Full lesson')}',
                          style: const TextStyle(
                              fontSize: 11, color: AppColors.dim),
                        ),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: () => Navigator.pushNamed(
                        context, '/courses/${l.courseSlug}'),
                    child: const Text('Course'),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 10),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: PillTabs(
                value: _tab,
                onChanged: (v) => setState(() => _tab = v),
                scrollable: false,
                items: [
                  (value: 'watch', label: 'Watch'),
                  (
                    value: 'notes',
                    label: 'Notes (${l.notes.length})',
                  ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            Expanded(
              child: _tab == 'watch' ? _watch(l) : _notes(l),
            ),
          ],
        ),
      ),
    );
  }

  Widget _watch(LessonDetail l) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
      children: [
        AspectRatio(
          aspectRatio: 16 / 9,
          child: Container(
            decoration: BoxDecoration(
              color: AppColors.surface,
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Center(
              child: l.locked && !l.isPreview
                  ? _lockedPanel()
                  : _videoFailed
                      ? _lockedVideoPanel(l)
                      : Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            IconButton(
                              iconSize: 58,
                              color: AppColors.accent,
                              icon: const Icon(Icons.play_circle_fill),
                              onPressed: () => _play(l),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              _videoReady
                                  ? 'Streaming from secure storage'
                                  : 'Tap play to stream this lesson',
                              textAlign: TextAlign.center,
                              style: const TextStyle(
                                  fontSize: 11.5, color: AppColors.dim),
                            ),
                            if (!_videoReady) ...[
                              const SizedBox(height: 10),
                              FilledButton(
                                onPressed: () => _play(l),
                                child: const Text('Play lesson'),
                              ),
                            ],
                          ],
                        ),
            ),
          ),
        ),
        const SizedBox(height: 14),
        // Course-order navigation. It also makes the autoplay setting visible:
        // when on, the next lesson says so before it starts.
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: AppColors.surface,
            border: Border.all(color: AppColors.border),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              if (l.previousLesson != null)
                TextButton(
                  onPressed: () => _openLesson(l.previousLesson!.id),
                  style: TextButton.styleFrom(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(0, 30),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  child: const Text('← Previous',
                      style:
                          TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                )
              else
                const Text('Start of course',
                    style: TextStyle(fontSize: 11, color: AppColors.dim)),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  l.nextLesson == null
                      ? 'Last lesson in this course'
                      : 'Up next ${l.nextLesson!.title}'
                          '${_autoplayNext ? ' · autoplays' : ''}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 11, color: AppColors.dim),
                ),
              ),
              if (l.nextLesson != null)
                TextButton(
                  onPressed: () => _openLesson(l.nextLesson!.id),
                  style: TextButton.styleFrom(
                    padding: EdgeInsets.zero,
                    minimumSize: const Size(0, 30),
                    tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  ),
                  child: const Text('Next →',
                      style:
                          TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                ),
            ],
          ),
        ),
        const SizedBox(height: 14),
        Container(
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
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                            _completed
                                ? 'Completed'
                                : 'Mark this lesson complete',
                            style: const TextStyle(
                                fontSize: 13, fontWeight: FontWeight.w700)),
                        const SizedBox(height: 2),
                        Text(
                          _total > 0
                              ? '$_done of $_total lessons · $_pct%'
                              : 'Sign in to keep your place across devices',
                          style: const TextStyle(
                              fontSize: 10.5, color: AppColors.dim),
                        ),
                      ],
                    ),
                  ),
                  FilledButton.tonal(
                    onPressed: _marking ? null : _toggleComplete,
                    child: Text(
                      _marking
                          ? 'Saving…'
                          : _completed
                              ? '✓ Complete'
                              : 'Mark complete',
                      style: const TextStyle(fontSize: 11.5),
                    ),
                  ),
                ],
              ),
              if (_total > 0) ...[
                const SizedBox(height: 9),
                ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: LinearProgressIndicator(
                    value: _total == 0 ? 0 : _done / _total,
                    minHeight: 5,
                    backgroundColor: AppColors.surfaceRaised,
                    valueColor:
                        const AlwaysStoppedAnimation<Color>(AppColors.accent),
                  ),
                ),
              ],
              const SizedBox(height: 10),
              InkWell(
                onTap: () => _explain(l),
                child: const Padding(
                  padding: EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      Icon(Icons.auto_awesome,
                          size: 13, color: AppColors.accent),
                      SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          'Explain this lesson with the study assistant',
                          style: TextStyle(
                              fontSize: 11.5,
                              fontWeight: FontWeight.w700,
                              color: AppColors.accent),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
        if (l.attachments.isNotEmpty) ...[
          const SectionHead(title: 'Download course files'),
          for (final a in l.attachments)
            Container(
              margin: const EdgeInsets.only(bottom: 8),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppColors.surface,
                border: Border.all(color: AppColors.border),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  const Icon(Icons.inventory_2_outlined,
                      size: 18, color: AppColors.accent),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(_attachmentTitle(a),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                                fontSize: 12.5, fontWeight: FontWeight.w600)),
                        Text(
                          '${a.fileType} · '
                          '${a.sizeMb > 0 ? '${a.sizeMb.toStringAsFixed(1)} MB' : 'size unknown'}',
                          style: const TextStyle(
                              fontSize: 10, color: AppColors.dim),
                        ),
                      ],
                    ),
                  ),
                  FilledButton.tonal(
                    onPressed: () => _downloadAttachment(a),
                    child:
                        const Text('Download', style: TextStyle(fontSize: 11)),
                  ),
                ],
              ),
            ),
        ],
        if (l.files.isNotEmpty) ...[
          const SectionHead(title: 'Available downloads'),
          for (final f in l.files)
            Container(
              margin: const EdgeInsets.only(bottom: 8),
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
                      Text(f.label,
                          style: const TextStyle(
                              fontSize: 12.5, fontWeight: FontWeight.w700)),
                      if (f.isBest) ...[
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 4, vertical: 1),
                          decoration: BoxDecoration(
                            color: AppColors.accent,
                            borderRadius: BorderRadius.circular(3),
                          ),
                          child: const Text('BEST',
                              style: TextStyle(
                                  fontSize: 8,
                                  fontWeight: FontWeight.w800,
                                  color: Colors.black)),
                        ),
                      ],
                      if (f.hasSubtitles) ...[
                        const SizedBox(width: 5),
                        _MiniTag('SUB'),
                      ],
                      if (f.audio != null && f.audio!.isNotEmpty) ...[
                        const SizedBox(width: 5),
                        _MiniTag(f.audio!),
                      ],
                      const Spacer(),
                      Text(
                        '${f.sizeMb.toStringAsFixed(1)} MB · ${f.codec ?? f.format}',
                        style:
                            const TextStyle(fontSize: 10, color: AppColors.dim),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 6,
                    children: [
                      FilledButton.tonal(
                        onPressed: _sending == null
                            ? () => _sendToTelegram(f.label)
                            : null,
                        child: Text(
                            _sending == f.label
                                ? 'Sending…'
                                : '⚡ Send to Telegram',
                            style: const TextStyle(fontSize: 11)),
                      ),
                      OutlinedButton(
                        onPressed: _copyLink,
                        child: const Text('Copy lesson link',
                            style: TextStyle(fontSize: 11)),
                      ),
                      OutlinedButton(
                        onPressed: () => _openUrl(
                            'https://t.me/share/url?url=${Uri.encodeQueryComponent('$_webApp/courses/${l.courseSlug}/lessons/${widget.lessonId}')}'),
                        child: const Text('Share on Telegram',
                            style: TextStyle(fontSize: 11)),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ],
        const SizedBox(height: 8),
        OutlinedButton.icon(
          onPressed: () => Navigator.pushNamed(context, '/offline'),
          icon: const Icon(Icons.download_done_outlined, size: 16),
          label: const Text('Offline library'),
        ),
      ],
    );
  }

  Widget _lockedPanel() {
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text('🔒', style: TextStyle(fontSize: 26)),
          const SizedBox(height: 6),
          const Text('This lesson is part of Premium',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          const Text(
            'The outline is free; the video, notes and files need an active plan.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 11, color: AppColors.dim),
          ),
          const SizedBox(height: 10),
          FilledButton(
            onPressed: () => Navigator.pushNamed(context, '/premium'),
            child: const Text('Go Premium'),
          ),
        ],
      ),
    );
  }

  Widget _lockedVideoPanel(LessonDetail l) {
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Text('🔒', style: TextStyle(fontSize: 26)),
          const SizedBox(height: 6),
          const Text('This lesson is locked',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          const Text(
            'Sign in, or upgrade to Premium, to watch this lesson.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 11, color: AppColors.dim),
          ),
          const SizedBox(height: 10),
          FilledButton(
            onPressed: () =>
                Navigator.pushNamed(context, '/courses/${l.courseSlug}'),
            child: const Text('Go to course'),
          ),
        ],
      ),
    );
  }

  Widget _notes(LessonDetail l) {
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 40),
      children: [
        if (l.notes.isEmpty)
          Container(
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(
              color: AppColors.surface,
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(14),
            ),
            child: Text(
              l.locked
                  ? 'These notes are part of Premium. The lesson outline is free; the notes and downloadable files need an active plan.'
                  : 'No notes for this lesson yet.',
              textAlign: TextAlign.center,
              style: const TextStyle(
                  fontSize: 12, height: 1.55, color: AppColors.dim),
            ),
          ),
        for (final n in l.notes)
          Container(
            margin: const EdgeInsets.only(bottom: 10),
            decoration: BoxDecoration(
              color: AppColors.surface,
              border: Border.all(color: AppColors.border),
              borderRadius: BorderRadius.circular(14),
            ),
            clipBehavior: Clip.antiAlias,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(n.title,
                            style: const TextStyle(
                                fontSize: 13.5, fontWeight: FontWeight.w700)),
                      ),
                      if (n.isCheatsheet)
                        Container(
                          padding: const EdgeInsets.symmetric(
                              horizontal: 5, vertical: 1),
                          decoration: BoxDecoration(
                            color: AppColors.accentSoft,
                            borderRadius: BorderRadius.circular(3),
                          ),
                          child: const Text('CHEAT-SHEET',
                              style: TextStyle(
                                  fontSize: 8,
                                  fontWeight: FontWeight.w800,
                                  color: AppColors.accent)),
                        ),
                    ],
                  ),
                ),
                if (n.richText.isNotEmpty)
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.fromLTRB(14, 10, 14, 14),
                    decoration: const BoxDecoration(
                      border: Border(top: BorderSide(color: AppColors.border)),
                    ),
                    child: _NoteMarkdown(text: n.richText),
                  ),
                for (final url in n.imageUrls)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(14, 0, 14, 10),
                    child: ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: Image.network(url,
                          fit: BoxFit.cover,
                          errorBuilder: (_, __, ___) =>
                              const SizedBox.shrink()),
                    ),
                  ),
              ],
            ),
          ),
        if (l.locked)
          FilledButton(
            onPressed: () => Navigator.pushNamed(context, '/premium'),
            child: const Text('Go Premium'),
          ),
        const SizedBox(height: 8),
        Text(
          'Notes are written by the instructor. Downloadable files live on the Watch tab.',
          style: const TextStyle(
              fontSize: 10.5, height: 1.6, color: AppColors.dim),
        ),
      ],
    );
  }

  /// The seeded notes carry light markdown. The web renders the same subset —
  /// headings, bullet lists with a bold term, paragraphs — so the app mirrors
  /// it instead of flattening the instructor's structure into one wall.
}

/// A tag the size of the web's `SUB` / audio chips on a download variant.
class _MiniTag extends StatelessWidget {
  const _MiniTag(this.label);
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(3),
      ),
      child: Text(label,
          style: const TextStyle(fontSize: 8, color: AppColors.ink4)),
    );
  }
}

/// The web's `mediaTitle` for attachments: a Cloudinary id says nothing to a
/// reader, so fall back to the generic noun.
String _attachmentTitle(LessonAttachment a) {
  final name = a.fileName.trim();
  if (name.isNotEmpty && !_isOpaqueFileName(name)) return name;
  return 'Course file';
}

bool _isOpaqueFileName(String name) {
  final parts = name.split('/');
  var stem = parts.isEmpty ? name : parts.last;
  stem =
      stem.replaceFirst(RegExp(r'\.[a-z0-9]{1,5}$', caseSensitive: false), '');
  if (stem.length < 12 || RegExp(r'[\s._-]').hasMatch(stem)) return false;
  if (!RegExp(r'\d').hasMatch(stem)) return false;
  final letters = stem.replaceAll(RegExp(r'[^a-z]', caseSensitive: false), '');
  final vowels = stem.replaceAll(RegExp(r'[^aeiou]', caseSensitive: false), '');
  return letters.isNotEmpty && vowels.length / letters.length < .25;
}

/// Mirrors the web's tiny `renderMarkdown` for the seeded notes.
class _NoteMarkdown extends StatelessWidget {
  const _NoteMarkdown({required this.text});
  final String text;

  static final _bold = RegExp(r'\*\*(.+?)\*\*');

  @override
  Widget build(BuildContext context) {
    final blocks = <Widget>[];
    final bullets = <String>[];

    void flushBullets() {
      if (bullets.isEmpty) return;
      blocks.add(
        Padding(
          padding: const EdgeInsets.only(top: 2, bottom: 2),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              for (final item in bullets)
                Padding(
                  padding: const EdgeInsets.only(bottom: 3),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text('•  ',
                          style: TextStyle(
                              fontSize: 12.5,
                              height: 1.65,
                              color: AppColors.ink3)),
                      Expanded(child: _inline(item, boldTerm: true)),
                    ],
                  ),
                ),
            ],
          ),
        ),
      );
      bullets.clear();
    }

    for (final raw in text.replaceAll('\r\n', '\n').split('\n')) {
      final line = raw.trim();
      if (line.startsWith('### ')) {
        flushBullets();
        blocks.add(_heading(line.substring(4)));
      } else if (line.startsWith('## ')) {
        flushBullets();
        blocks.add(_heading(line.substring(3)));
      } else if (line.startsWith('# ')) {
        flushBullets();
        blocks.add(_heading(line.substring(2)));
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        bullets.add(line.substring(2));
      } else if (line.isEmpty) {
        flushBullets();
      } else {
        flushBullets();
        blocks.add(Padding(
          padding: const EdgeInsets.only(top: 2, bottom: 2),
          child: _inline(line),
        ));
      }
    }
    flushBullets();
    if (blocks.isEmpty) return const SizedBox.shrink();
    return Column(
        crossAxisAlignment: CrossAxisAlignment.start, children: blocks);
  }

  Widget _heading(String value) {
    return Padding(
      padding: const EdgeInsets.only(top: 8, bottom: 4),
      child: Text(value,
          style: const TextStyle(
              fontSize: 13,
              fontWeight: FontWeight.w700,
              color: AppColors.text)),
    );
  }

  Widget _inline(String value, {bool boldTerm = false}) {
    final spans = <InlineSpan>[];
    var rest = value;
    if (boldTerm) {
      final colon = rest.indexOf(':');
      if (colon > 0 && !rest.substring(0, colon).contains('**')) {
        spans.add(TextSpan(
            text: rest.substring(0, colon).trim(),
            style: const TextStyle(
                fontWeight: FontWeight.w700, color: AppColors.text)));
        rest = rest.substring(colon);
      }
    }
    while (true) {
      final m = _bold.firstMatch(rest);
      if (m == null) break;
      if (m.start > 0) spans.add(TextSpan(text: rest.substring(0, m.start)));
      spans.add(TextSpan(
          text: m.group(1),
          style: const TextStyle(
              fontWeight: FontWeight.w700, color: AppColors.text)));
      rest = rest.substring(m.end);
    }
    if (rest.isNotEmpty) spans.add(TextSpan(text: rest));
    return RichText(
      text: TextSpan(
        style: const TextStyle(
            fontSize: 12.5, height: 1.65, color: AppColors.ink3),
        children: spans,
      ),
    );
  }
}
