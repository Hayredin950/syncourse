import 'package:flutter/material.dart';

import '../api.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// `/legal/<type>` — the published terms, privacy and refund documents.
///
/// The text itself is public; the acceptance panel only appears for a signed-in
/// reader who has not agreed to the current version. A document that fails to
/// load is an error, not "coming soon" under an Accept button.
class LegalScreen extends StatefulWidget {
  const LegalScreen({super.key, required this.type});

  final String type;

  @override
  State<LegalScreen> createState() => _LegalScreenState();
}

class _LegalScreenState extends State<LegalScreen> {
  static const _titles = {
    'terms': 'Terms of Service',
    'privacy': 'Privacy Policy',
    'refund': 'Refund Policy',
  };

  Map<String, dynamic>? _doc;
  Map<String, dynamic>? _pending;
  Map<String, dynamic>? _accepted;
  bool _loading = true;
  bool _failed = false;
  bool _busy = false;
  String? _error;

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
      final doc = await Api.legalDoc(widget.type);
      if (!mounted) return;
      setState(() {
        _doc = doc;
        _loading = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _failed = true;
        _loading = false;
      });
      return;
    }
    await _loadStatus();
  }

  Future<void> _loadStatus() async {
    if (await Api.loadToken() == null) return;
    try {
      final status = await Api.legalStatus();
      if (!mounted) return;
      setState(() {
        _pending = _find(status['pending']);
        _accepted = _find(status['accepted']);
      });
    } catch (_) {
      /* The prompt is a nudge, not a gate; a failure stays silent. */
    }
  }

  Map<String, dynamic>? _find(dynamic list) {
    for (final e in (list as List?) ?? const []) {
      if (e is Map && e['type'] == widget.type) {
        return Map<String, dynamic>.from(e);
      }
    }
    return null;
  }

  Future<void> _accept() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final status = await Api.acceptLegal([widget.type]);
      if (!mounted) return;
      setState(() {
        _pending = _find(status['pending']);
        _accepted = _find(status['accepted']);
      });
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final doc = _doc;
    final title = doc?['title'] as String? ?? _titles[widget.type] ?? 'Legal';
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
              const SyncourseHeader(title: 'Legal', showBack: true),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('SYNCOURSE LEGAL',
                        style: TextStyle(
                            fontSize: 9,
                            fontWeight: FontWeight.w800,
                            letterSpacing: 1.1,
                            color: AppColors.accent)),
                    const SizedBox(height: 6),
                    Text(
                      title,
                      style: const TextStyle(
                          fontSize: 30,
                          height: 1.1,
                          fontWeight: FontWeight.w900,
                          letterSpacing: -0.9,
                          color: AppColors.text),
                    ),
                    if (doc != null) ...[
                      const SizedBox(height: 6),
                      Text(
                        'Version ${doc['version'] ?? '—'} · effective ${_stamp(doc['effectiveAt'])}'
                        '${doc['updatedAt'] == doc['effectiveAt'] ? '' : ' · last edited ${_stamp(doc['updatedAt'])}'}',
                        style: const TextStyle(
                            fontSize: 11.5, color: AppColors.dim),
                      ),
                    ],
                  ],
                ),
              ),
              if (_pending != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                  child: _ConsentPanel(
                    pending: _pending!,
                    busy: _busy,
                    unavailable: _loading || _failed || doc == null,
                    error: _error,
                    onAccept: _accept,
                  ),
                )
              else if (_accepted != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                  child: Text(
                    'You accepted version ${_accepted!['version'] ?? '—'} on ${_stamp(_accepted!['acceptedAt'])}.',
                    style:
                        const TextStyle(fontSize: 11.5, color: AppColors.dim),
                  ),
                ),
              const SizedBox(height: 18),
              if (_loading)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 40),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_failed)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: StatusView(
                    icon: Icons.description_outlined,
                    title: 'We couldn’t load this document',
                    message:
                        'The text is there — the request for it failed. Try again, or reach us at legal@syncourse.app.',
                    actionLabel: 'Try again',
                    onAction: _load,
                  ),
                )
              else
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: _Markdown(
                    text: (doc?['bodyMd'] as String?)?.trim().isNotEmpty == true
                        ? doc!['bodyMd'] as String
                        : 'This document is not published yet.',
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  static String _stamp(dynamic iso) {
    final d = DateTime.tryParse(iso as String? ?? '');
    if (d == null) return '—';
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
    return '${d.day} ${months[d.month - 1]} ${d.year}';
  }
}

class _ConsentPanel extends StatelessWidget {
  const _ConsentPanel({
    required this.pending,
    required this.busy,
    required this.unavailable,
    required this.error,
    required this.onAccept,
  });

  final Map<String, dynamic> pending;
  final bool busy;
  final bool unavailable;
  final String? error;
  final VoidCallback onAccept;

  @override
  Widget build(BuildContext context) {
    final previous = pending['previousVersion'] as String?;
    final summary = pending['changeSummary'] as String?;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        border: Border.all(color: AppColors.border),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            previous != null
                ? 'Updated since you accepted v$previous'
                : 'Not accepted yet',
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
          ),
          if (summary != null && summary.isNotEmpty) ...[
            const SizedBox(height: 4),
            Text(summary,
                style: const TextStyle(
                    fontSize: 12, height: 1.5, color: AppColors.dim)),
          ],
          if (error != null) ...[
            const SizedBox(height: 8),
            Text(error!,
                style: const TextStyle(fontSize: 12, color: AppColors.danger)),
          ],
          const SizedBox(height: 12),
          FilledButton(
            onPressed: busy || unavailable ? null : onAccept,
            child: Text(
              busy
                  ? 'Saving…'
                  : unavailable
                      ? 'Document unavailable'
                      : 'Accept version ${pending['version'] ?? ''}',
            ),
          ),
        ],
      ),
    );
  }
}

/// The app-wide consent nudge, mirroring the web's `LegalConsent`: it asks once
/// per session for documents the reader has not agreed to in their current
/// version, and never blocks the app.
Future<void> showLegalConsentSheet(
  BuildContext context,
  List<Map<String, dynamic>> pending,
) async {
  var busy = false;
  String? error;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    backgroundColor: AppColors.surface,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
    ),
    builder: (sheetContext) => StatefulBuilder(
      builder: (sheetContext, setSheet) {
        final changed =
            pending.where((d) => d['previousVersion'] != null).toList();
        final isUpdate = changed.isNotEmpty;
        Future<void> accept() async {
          setSheet(() {
            busy = true;
            error = null;
          });
          try {
            await Api.acceptLegal(pending.map((d) => '${d['type']}').toList());
            if (sheetContext.mounted) Navigator.pop(sheetContext);
          } catch (e) {
            if (sheetContext.mounted) {
              setSheet(() {
                error = '$e';
                busy = false;
              });
            }
          }
        }

        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 18, 20, 22),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  isUpdate
                      ? 'Your agreement has changed'
                      : 'Before you continue',
                  style: const TextStyle(
                      fontSize: 19, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(
                  isUpdate
                      ? 'Your account is still active — we just need your agreement to the new wording.'
                      : 'A quick one-time confirmation so you know where you stand with us.',
                  style: const TextStyle(fontSize: 12, color: AppColors.dim),
                ),
                const SizedBox(height: 14),
                for (final d in pending)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: AppColors.surfaceRaised,
                        border: Border.all(color: AppColors.border),
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${d['title'] ?? 'Document'}  ·  v${d['version'] ?? ''}',
                            style: const TextStyle(
                                fontSize: 13, fontWeight: FontWeight.w700),
                          ),
                          if ((d['changeSummary'] as String?)?.isNotEmpty ==
                              true) ...[
                            const SizedBox(height: 3),
                            Text(d['changeSummary'] as String,
                                style: const TextStyle(
                                    fontSize: 11.5,
                                    height: 1.5,
                                    color: AppColors.dim)),
                          ],
                          Align(
                            alignment: Alignment.centerLeft,
                            child: TextButton(
                              style: TextButton.styleFrom(
                                padding: EdgeInsets.zero,
                                minimumSize: const Size(0, 32),
                              ),
                              onPressed: () {
                                Navigator.pop(sheetContext);
                                Navigator.pushNamed(
                                    context, '/legal/${d['type']}');
                              },
                              child: const Text('Read it',
                                  style: TextStyle(fontSize: 12)),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                if (error != null) ...[
                  const SizedBox(height: 4),
                  Text(error!,
                      style: const TextStyle(
                          fontSize: 12, color: AppColors.danger)),
                ],
                const SizedBox(height: 6),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed:
                            busy ? null : () => Navigator.pop(sheetContext),
                        child: const Text('Later'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      flex: 2,
                      child: FilledButton(
                        onPressed: busy ? null : accept,
                        child: Text(
                          busy
                              ? 'Saving…'
                              : pending.length == 1
                                  ? 'Accept'
                                  : pending.length == 2
                                      ? 'Accept both'
                                      : 'Accept all',
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    ),
  );
}

/// A small markdown subset: headings, bullets, numbered lists, quotes and
/// horizontal rules. Emphasis markers are dropped rather than shown raw, which
/// is what the legal copy uses in practice.
class _Markdown extends StatelessWidget {
  const _Markdown({required this.text});
  final String text;

  static String _inline(String s) => s
      .replaceAllMapped(RegExp(r'\*\*(.+?)\*\*'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'__(.+?)__'), (m) => m.group(1)!)
      .replaceAllMapped(
          RegExp(r'(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'`(.+?)`'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'\[(.+?)\]\((.+?)\)'), (m) => m.group(1)!);

  @override
  Widget build(BuildContext context) {
    final blocks = <Widget>[];
    for (final raw in text.split('\n')) {
      final line = raw.trimRight();
      final trimmed = line.trim();
      if (trimmed.isEmpty) {
        blocks.add(const SizedBox(height: 8));
      } else if (trimmed == '---' || trimmed == '***') {
        blocks.add(const Padding(
          padding: EdgeInsets.symmetric(vertical: 10),
          child: DividerLine(indent: 0, endIndent: 0),
        ));
      } else if (line.startsWith('### ')) {
        blocks.add(_heading(line.substring(4), 14.5));
      } else if (line.startsWith('## ')) {
        blocks.add(_heading(line.substring(3), 17));
      } else if (line.startsWith('# ')) {
        blocks.add(_heading(line.substring(2), 20));
      } else if (line.startsWith('> ')) {
        blocks.add(Container(
          margin: const EdgeInsets.only(bottom: 6),
          padding: const EdgeInsets.only(left: 10),
          decoration: const BoxDecoration(
            border: Border(left: BorderSide(color: AppColors.accent, width: 2)),
          ),
          child: Text(_inline(line.substring(2)),
              style: const TextStyle(
                  fontSize: 13, height: 1.6, color: AppColors.ink3)),
        ));
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        blocks.add(_bullet(_inline(line.substring(2))));
      } else if (RegExp(r'^\d+\.\s').hasMatch(line)) {
        final marker = line.split('.').first;
        blocks.add(_bullet(
            _inline(line.substring(line.indexOf('.') + 1).trim()),
            marker: '$marker.'));
      } else {
        blocks.add(Padding(
          padding: const EdgeInsets.only(bottom: 4),
          child: Text(_inline(line),
              style: const TextStyle(
                  fontSize: 13, height: 1.65, color: AppColors.ink3)),
        ));
      }
    }
    return Column(
        crossAxisAlignment: CrossAxisAlignment.start, children: blocks);
  }

  Widget _bullet(String text, {String marker = '•'}) => Padding(
        padding: const EdgeInsets.only(left: 4, bottom: 4),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('$marker ',
                style: const TextStyle(fontSize: 13, color: AppColors.accent)),
            Expanded(
              child: Text(text,
                  style: const TextStyle(
                      fontSize: 13, height: 1.6, color: AppColors.ink3)),
            ),
          ],
        ),
      );

  Widget _heading(String text, double size) => Padding(
        padding: const EdgeInsets.only(top: 10, bottom: 6),
        child: Text(text,
            style: TextStyle(
                fontSize: size,
                height: 1.3,
                fontWeight: FontWeight.w800,
                color: AppColors.text)),
      );
}
