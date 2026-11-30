import 'package:flutter/material.dart';

import '../api.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// `/updates` — the public "What's new" feed.
///
/// Release notes are written in the admin console, so this screen needs no app
/// release to stay current. It is deliberately separate from `/changelog`,
/// which lists app builds and drives the in-app update prompt.
class UpdatesScreen extends StatefulWidget {
  const UpdatesScreen({super.key});

  @override
  State<UpdatesScreen> createState() => _UpdatesScreenState();
}

class _UpdatesScreenState extends State<UpdatesScreen> {
  List<Map<String, dynamic>> _notes = const [];
  bool _loading = true;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final notes = await Api.updates();
      if (!mounted) return;
      setState(() {
        _notes = notes;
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

  String _day(String? iso) {
    final d = DateTime.tryParse(iso ?? '');
    if (d == null) return '';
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
                title: "What's new",
                showBack: Navigator.canPop(context),
              ),
              const Padding(
                padding: EdgeInsets.fromLTRB(16, 0, 16, 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(Icons.auto_awesome,
                            size: 18, color: AppColors.accent),
                        SizedBox(width: 7),
                        Text("What's new",
                            style: TextStyle(
                                fontSize: 25,
                                fontWeight: FontWeight.w900,
                                letterSpacing: -0.7,
                                color: AppColors.text)),
                      ],
                    ),
                    SizedBox(height: 6),
                    Text(
                      'Product changes, fixes and improvements — written by the team, newest first.',
                      style: TextStyle(
                          fontSize: 13, height: 1.55, color: AppColors.dim),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 18),
              if (_loading)
                const Padding(
                  padding: EdgeInsets.symmetric(vertical: 60),
                  child: Center(child: CircularProgressIndicator()),
                )
              else if (_error != null)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16),
                  child: LoadError(
                    message: 'Could not load updates.',
                    onRetry: _load,
                  ),
                )
              else if (_notes.isEmpty)
                const Padding(
                  padding: EdgeInsets.symmetric(horizontal: 16),
                  child: StatusView(
                    icon: Icons.auto_awesome_outlined,
                    title: 'No release notes yet',
                    message: 'The first one will appear here.',
                  ),
                )
              else
                for (final note in _notes)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                    child: Container(
                      padding: const EdgeInsets.all(15),
                      decoration: BoxDecoration(
                        color: AppColors.surface,
                        border: Border.all(color: AppColors.border),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            crossAxisAlignment: CrossAxisAlignment.baseline,
                            textBaseline: TextBaseline.alphabetic,
                            children: [
                              Container(
                                padding: const EdgeInsets.symmetric(
                                    horizontal: 8, vertical: 3),
                                decoration: BoxDecoration(
                                  color: AppColors.accentSoft,
                                  borderRadius: BorderRadius.circular(999),
                                ),
                                child: Text('v${note['version'] ?? ''}',
                                    style: const TextStyle(
                                        fontSize: 10.5,
                                        fontWeight: FontWeight.w800,
                                        color: AppColors.accent)),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  '${note['title'] ?? ''}',
                                  style: const TextStyle(
                                      fontSize: 15.5,
                                      fontWeight: FontWeight.w700,
                                      color: AppColors.text),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Text(_day(note['publishedAt'] as String?),
                                  style: const TextStyle(
                                      fontSize: 10.5, color: AppColors.dim)),
                            ],
                          ),
                          const SizedBox(height: 10),
                          _NoteBody(body: '${note['body'] ?? ''}'),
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

/// Light markdown, rendered as readable prose.
///
/// The app has no full markdown renderer; headings and bullets are the two
/// things release notes actually use, so those are honoured and the emphasis
/// markers are dropped rather than shown raw.
class _NoteBody extends StatelessWidget {
  const _NoteBody({required this.body});
  final String body;

  static String _inline(String text) => text
      .replaceAllMapped(RegExp(r'\*\*(.+?)\*\*'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'__(.+?)__'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'`(.+?)`'), (m) => m.group(1)!)
      .replaceAllMapped(RegExp(r'\[(.+?)\]\((.+?)\)'), (m) => m.group(1)!);

  @override
  Widget build(BuildContext context) {
    final lines = body.split('\n');
    final blocks = <Widget>[];
    for (final raw in lines) {
      final line = raw.trimRight();
      if (line.trim().isEmpty) {
        blocks.add(const SizedBox(height: 7));
      } else if (line.startsWith('### ')) {
        blocks.add(_heading(line.substring(4), 14.5));
      } else if (line.startsWith('## ')) {
        blocks.add(_heading(line.substring(3), 16.5));
      } else if (line.startsWith('# ')) {
        blocks.add(_heading(line.substring(2), 18.5));
      } else if (line.startsWith('- ') || line.startsWith('* ')) {
        blocks.add(Padding(
          padding: const EdgeInsets.only(left: 4, bottom: 3),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text('• ',
                  style: TextStyle(fontSize: 13, color: AppColors.accent)),
              Expanded(
                child: Text(_inline(line.substring(2)),
                    style: const TextStyle(
                        fontSize: 13, height: 1.55, color: AppColors.ink3)),
              ),
            ],
          ),
        ));
      } else {
        blocks.add(Padding(
          padding: const EdgeInsets.only(bottom: 3),
          child: Text(_inline(line),
              style: const TextStyle(
                  fontSize: 13, height: 1.6, color: AppColors.ink3)),
        ));
      }
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: blocks,
    );
  }

  Widget _heading(String text, double size) => Padding(
        padding: const EdgeInsets.only(top: 4, bottom: 5),
        child: Text(text,
            style: TextStyle(
                fontSize: size,
                fontWeight: FontWeight.w800,
                color: AppColors.text)),
      );
}
