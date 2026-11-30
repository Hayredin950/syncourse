import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../theme.dart';
import '../widgets/ui.dart';

/// Support, as a conversation rather than a mailto link.
///
/// The same ticket the web page and the bot write to: a reader sends a
/// message, an agent answers, and the answer is also a bell notification. This
/// screen lists the reader's own threads, opens one with its full history and
/// lets them reply, so a phone-only reader is never stuck with an email client.
class SupportScreen extends StatefulWidget {
  const SupportScreen({super.key});

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  final _composer = TextEditingController();
  final _scroll = ScrollController();

  List<Map<String, dynamic>> _tickets = [];
  Map<String, dynamic>? _detail;
  Map<String, dynamic> _settings = const {};
  String? _openId;
  bool _loading = true;
  bool _sending = false;
  bool _signedOut = false;
  String? _error;
  String? _notice;
  String? _initialTicket;
  bool _argsRead = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_argsRead) return;
    _argsRead = true;
    // A support_reply notification opens `/support?ticket=<id>`; the router
    // passes that id as the route argument so the thread opens straight away.
    final arg = ModalRoute.of(context)?.settings.arguments;
    if (arg is String && arg.isNotEmpty) _initialTicket = arg;
    _load();
  }

  @override
  void dispose() {
    _composer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    // The contact card is public; the thread is not. Ask for both, but only the
    // thread decides whether this is a signed-out screen.
    final settings =
        await Api.supportSettings().catchError((_) => <String, dynamic>{});
    if (!mounted) return;
    setState(() => _settings = Map<String, dynamic>.from(settings));
    try {
      final list = await Api.get('/support/tickets');
      if (!mounted) return;
      setState(() {
        _tickets = ((list as List?) ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
        _signedOut = false;
        _loading = false;
      });
      final open = _openId ?? _initialTicket;
      if (open != null) await _open(open, silent: _openId == null);
      _initialTicket = null;
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() {
        _signedOut = e.status == 401;
        _loading = false;
        _error = _signedOut ? null : e.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error =
            'Could not reach support. Check your connection and try again.';
      });
    }
  }

  Future<void> _open(String id, {bool silent = false}) async {
    if (!silent) setState(() => _openId = id);
    try {
      final d = await Api.get('/support/tickets/$id');
      if (!mounted) return;
      setState(() {
        _detail = Map<String, dynamic>.from(d as Map);
        _openId = id;
      });
      _toBottom();
    } catch (_) {
      if (!mounted) return;
      if (!silent) setState(() => _error = 'Could not open that conversation.');
    }
  }

  void _toBottom() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(_scroll.position.maxScrollExtent,
          duration: const Duration(milliseconds: 220), curve: Curves.easeOut);
    });
  }

  Future<void> _send() async {
    final body = _composer.text.trim();
    if (body.length < 4 || _sending) return;
    setState(() {
      _sending = true;
      _notice = null;
    });
    try {
      if (_openId == null) {
        await Api.post('/support/tickets', {'message': body});
        _composer.clear();
        setState(
            () => _notice = 'Sent. The team will reply here and in your bell.');
        await _load();
      } else {
        await Api.post('/support/tickets/$_openId/messages', {'message': body});
        _composer.clear();
        await _open(_openId!);
        await _refreshList();
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _notice = e.message);
    } catch (_) {
      if (mounted) {
        setState(() => _notice = 'Could not send that. Try again in a moment.');
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _refreshList() async {
    try {
      final list = await Api.get('/support/tickets');
      if (!mounted) return;
      setState(() {
        _tickets = ((list as List?) ?? [])
            .map((e) => Map<String, dynamic>.from(e as Map))
            .toList();
      });
    } catch (_) {}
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
            SyncourseHeader(
              title: _openId == null ? 'Support' : 'Conversation',
              showBack: true,
            ),
            Expanded(child: _body()),
            if (!_signedOut) _composerBar(),
          ],
        ),
      ),
    );
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) return LoadError(message: _error!, onRetry: _load);
    if (_signedOut) return _signedOutView();
    if (_openId != null) return _threadView();
    return _inboxView();
  }

  Widget _signedOutView() {
    final email = (_settings['email'] as String?)?.trim() ?? '';
    final telegram = (_settings['telegram'] as String?)?.trim() ?? '';
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 30),
      children: [
        const Text('Talk to a person',
            style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        const Text(
          'Sign in to open a conversation and keep the history. Without an account you can '
          'still write to us by email or on Telegram.',
          style: TextStyle(fontSize: 13, height: 1.55, color: AppColors.ink3),
        ),
        const SizedBox(height: 18),
        FilledButton(
          onPressed: () => Navigator.pushNamed(context, '/auth'),
          child: const Text('Sign in'),
        ),
        if (email.isNotEmpty) ...[
          const SizedBox(height: 10),
          OutlinedButton(
            onPressed: () => _openLink('mailto:$email'),
            child: Text('Email $email'),
          ),
        ],
        if (telegram.isNotEmpty) ...[
          const SizedBox(height: 10),
          OutlinedButton(
            onPressed: () => _openLink(telegram),
            child: const Text('Message on Telegram'),
          ),
        ],
        if ((_settings['note'] as String?)?.trim().isNotEmpty == true) ...[
          const SizedBox(height: 18),
          Text('${_settings['note']}',
              style: const TextStyle(
                  fontSize: 12, height: 1.5, color: AppColors.dim)),
        ],
      ],
    );
  }

  Widget _inboxView() {
    if (_tickets.isEmpty) {
      return const StatusView(
        icon: Icons.forum_outlined,
        title: 'No conversations yet',
        message:
            'Send a message below. Billing, a broken file, an account question — '
            'the same thread answers all of it.',
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
        itemCount: _tickets.length,
        separatorBuilder: (_, __) => const DividerLine(),
        itemBuilder: (context, i) {
          final t = _tickets[i];
          final last = t['lastMessage'] is Map
              ? Map<String, dynamic>.from(t['lastMessage'] as Map)
              : null;
          final status = '${t['status'] ?? 'open'}';
          final answered = status == 'answered';
          return InkWell(
            onTap: () => _open('${t['id']}'),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 13),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '${t['subject'] ?? 'Support request'}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                              fontSize: 13.5, fontWeight: FontWeight.w700),
                        ),
                      ),
                      Text(_when('${t['lastMessageAt'] ?? t['createdAt']}'),
                          style: const TextStyle(
                              fontSize: 10.5, color: AppColors.ink3)),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    '${last?['body'] ?? ''}',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 12, height: 1.45, color: AppColors.ink3),
                  ),
                  const SizedBox(height: 6),
                  Row(
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(
                            horizontal: 7, vertical: 2),
                        decoration: BoxDecoration(
                          color: answered
                              ? AppColors.accent.withValues(alpha: 0.16)
                              : AppColors.surfaceRaised,
                          borderRadius: BorderRadius.circular(5),
                        ),
                        child: Text(
                          answered
                              ? 'Answered'
                              : status == 'closed'
                                  ? 'Closed'
                                  : 'Open',
                          style: TextStyle(
                            fontSize: 10,
                            fontWeight: FontWeight.w700,
                            color: answered ? AppColors.accent : AppColors.ink3,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text('${t['messageCount'] ?? 1} messages',
                          style: const TextStyle(
                              fontSize: 10.5, color: AppColors.dim)),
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

  Widget _threadView() {
    final d = _detail;
    if (d == null) return const Center(child: CircularProgressIndicator());
    final messages = ((d['messages'] as List?) ?? [])
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList();
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Row(
            children: [
              Expanded(
                child: Text(
                  '${d['subject'] ?? 'Support request'}',
                  style: const TextStyle(
                      fontSize: 13, fontWeight: FontWeight.w700),
                ),
              ),
              TextButton.icon(
                onPressed: () => setState(() {
                  _openId = null;
                  _detail = null;
                }),
                icon: const Icon(Icons.list_alt, size: 15),
                label: const Text('All'),
              ),
            ],
          ),
        ),
        Expanded(
          child: ListView.builder(
            controller: _scroll,
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 18),
            itemCount: messages.length,
            itemBuilder: (context, i) {
              final m = messages[i];
              final mine = '${m['direction']}' == 'user';
              return Align(
                alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
                child: Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.fromLTRB(13, 10, 13, 10),
                  constraints: BoxConstraints(
                      maxWidth: MediaQuery.sizeOf(context).width * 0.82),
                  decoration: BoxDecoration(
                    color: mine
                        ? AppColors.accent.withValues(alpha: 0.14)
                        : AppColors.surface,
                    borderRadius: BorderRadius.circular(13),
                    border: Border.all(color: AppColors.hairline),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '${m['body'] ?? ''}',
                        style: const TextStyle(fontSize: 13, height: 1.5),
                      ),
                      const SizedBox(height: 5),
                      Text(
                        '${mine ? 'You' : 'Support'} · ${_when('${m['createdAt']}')}',
                        style:
                            const TextStyle(fontSize: 10, color: AppColors.dim),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  Widget _composerBar() {
    final hint = _openId == null
        ? 'Describe the problem…'
        : 'Reply to this conversation…';
    return Container(
      padding: EdgeInsets.fromLTRB(
          16, 10, 16, 10 + MediaQuery.of(context).padding.bottom),
      decoration: const BoxDecoration(
        color: AppColors.surfaceSunk,
        border: Border(top: BorderSide(color: AppColors.hairline)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_notice != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Text(_notice!,
                  style:
                      const TextStyle(fontSize: 11.5, color: AppColors.ink3)),
            ),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: _composer,
                  minLines: 1,
                  maxLines: 5,
                  textCapitalization: TextCapitalization.sentences,
                  decoration: InputDecoration(
                    hintText: hint,
                    isDense: true,
                    filled: true,
                    fillColor: AppColors.surface,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                      borderSide: BorderSide.none,
                    ),
                  ),
                  onSubmitted: (_) => _send(),
                ),
              ),
              const SizedBox(width: 8),
              IconButton.filled(
                onPressed: _sending ? null : _send,
                icon: _sending
                    ? const SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.send, size: 18),
                tooltip: 'Send',
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _openLink(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null) return;
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }
}
