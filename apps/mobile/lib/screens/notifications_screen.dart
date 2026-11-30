import 'package:flutter/material.dart';

import '../api.dart';
import '../notifications.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// The bell feed, matching the web dropdown: newest first, unread highlighted,
/// "read all", and a tap that opens the linked screen.
class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  List<Map<String, dynamic>> _rows = [];
  int _unread = 0;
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
      final feed = await Api.notifications();
      NotificationsController.instance.applyFeed(feed);
      if (!mounted) return;
      setState(() {
        _rows = ((feed['notifications'] as List?) ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
        _unread = (feed['unread'] as num?)?.toInt() ?? 0;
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

  Future<void> _readAll() async {
    setState(() {
      _unread = 0;
      _rows = _rows.map((r) => {...r, 'read': true}).toList();
    });
    NotificationsController.instance.markAllReadLocal();
    try {
      await Api.markNotificationsRead();
    } catch (_) {
      // The local state is optimistic; a refresh will tell the truth.
    }
  }

  Future<void> _open(Map<String, dynamic> row) async {
    final id = row['id'] as String?;
    final link = row['deepLink'] as String?;
    setState(() {
      if (row['read'] != true) _unread = (_unread - 1).clamp(0, 999);
      _rows =
          _rows.map((r) => r['id'] == id ? {...r, 'read': true} : r).toList();
    });
    if (id != null) {
      NotificationsController.instance.markReadLocal(id);
      try {
        await Api.markNotificationsRead(id);
      } catch (_) {}
    }
    if (!mounted) return;
    if (link != null && link.startsWith('/')) {
      // `/support?ticket=<id>` is one screen with an argument, not a route
      // name; splitting keeps a deep link from landing on a 404.
      final parts = link.split('?');
      final args =
          parts.length > 1 ? Uri.splitQueryString(parts[1])['ticket'] : null;
      Navigator.pushNamed(context, parts.first, arguments: args);
    }
  }

  String _when(String? iso) {
    final at = DateTime.tryParse(iso ?? '');
    if (at == null) return '';
    final diff = DateTime.now().difference(at);
    if (diff.inMinutes < 1) return 'now';
    if (diff.inHours < 1) return '${diff.inMinutes}m';
    if (diff.inDays < 1) return '${diff.inHours}h';
    if (diff.inDays < 7) return '${diff.inDays}d';
    return '${at.day}/${at.month}/${at.year}';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.bg,
      body: SafeArea(
        child: Column(
          children: [
            SyncourseHeader(title: 'Notifications', showBack: true),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Row(
                children: [
                  Text(
                    _unread > 0 ? '$_unread unread' : 'All caught up',
                    style: const TextStyle(fontSize: 12, color: AppColors.ink3),
                  ),
                  const Spacer(),
                  if (_unread > 0)
                    TextButton(
                      onPressed: _readAll,
                      child: const Text('Read all'),
                    ),
                ],
              ),
            ),
            Expanded(child: _body()),
          ],
        ),
      ),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return LoadError(message: _error!, onRetry: _load);
    }
    if (_rows.isEmpty) {
      return const StatusView(
        icon: Icons.notifications_none,
        title: 'Nothing yet',
        message: 'Replies, new courses and Premium reminders land here.',
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 30),
        itemCount: _rows.length,
        separatorBuilder: (_, __) => const DividerLine(),
        itemBuilder: (context, i) {
          final row = _rows[i];
          final read = row['read'] == true;
          return InkWell(
            onTap: () => _open(row),
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 12),
              color: read
                  ? Colors.transparent
                  : AppColors.accent.withValues(alpha: 0.06),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(top: 5, right: 10),
                    child: Container(
                      width: 7,
                      height: 7,
                      decoration: BoxDecoration(
                        shape: BoxShape.circle,
                        color: read ? Colors.transparent : AppColors.accent,
                      ),
                    ),
                  ),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                '${row['title'] ?? ''}',
                                style: TextStyle(
                                  fontSize: 13.5,
                                  fontWeight:
                                      read ? FontWeight.w500 : FontWeight.w800,
                                  color: AppColors.ink1,
                                ),
                              ),
                            ),
                            Text(_when(row['createdAt'] as String?),
                                style: const TextStyle(
                                    fontSize: 10.5, color: AppColors.ink3)),
                          ],
                        ),
                        const SizedBox(height: 3),
                        Text(
                          '${row['body'] ?? ''}',
                          style: const TextStyle(
                              fontSize: 12,
                              height: 1.45,
                              color: AppColors.ink3),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}
