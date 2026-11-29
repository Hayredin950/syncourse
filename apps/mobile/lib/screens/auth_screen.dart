import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../theme.dart';

class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key});

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _name = TextEditingController();
  final _code = TextEditingController();
  bool _register = false;
  bool _loading = false;
  bool _verifying = false;
  bool _resendBusy = false;
  bool _googleBusy = false;
  bool? _googleEnabled;
  bool _githubBusy = false;
  bool? _githubEnabled;

  @override
  void initState() {
    super.initState();
    _loadProviders();
  }

  /// Ask the server which external sign-in providers exist. The web can always
  /// draw the button and let the API reject it; the app must not promise a
  /// Google flow the server cannot start.
  Future<void> _loadProviders() async {
    try {
      final providers = await Api.authProviders();
      if (mounted) {
        setState(() {
          _googleEnabled = providers['google'] == true;
          _githubEnabled = providers['github'] == true;
        });
      }
    } catch (_) {
      if (mounted) setState(() => _googleEnabled = false);
    }
  }

  Future<void> _startGoogle() async {
    setState(() => _googleBusy = true);
    final redirect = Uri.encodeComponent('syncourse://auth');
    final url = '$apiBase/api/auth/google?redirect=$redirect';
    final opened =
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    if (!mounted) return;
    setState(() => _googleBusy = false);
    if (!opened) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open the browser for Google')),
      );
    }
  }

  Future<void> _startGithub() async {
    setState(() => _githubBusy = true);
    final redirect = Uri.encodeComponent('syncourse://auth');
    final url = '$apiBase/api/auth/github?redirect=$redirect';
    final opened =
        await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    if (!mounted) return;
    setState(() => _githubBusy = false);
    if (!opened) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not open the browser for GitHub')),
      );
    }
  }

  void _githubUnavailable() {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text(
            'GitHub sign-in is not configured on this server yet. Use your email and password.'),
      ),
    );
  }

  void _googleUnavailable() {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(
        content: Text(
            'Google sign-in is not configured on this server yet. Use your email and password.'),
      ),
    );
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _name.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _loading = true);
    try {
      if (_register) {
        final needsVerification =
            await Api.register(_name.text, _email.text, _password.text);
        if (!mounted) return;
        if (needsVerification) {
          setState(() {
            _verifying = true;
            _loading = false;
          });
          return;
        }
      } else {
        await Api.login(_email.text, _password.text);
      }
      if (mounted) {
        Navigator.pop(context);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
              content: Text(_register
                  ? 'Account created — check your email to verify'
                  : 'Welcome back!')),
        );
      }
    } on ApiException catch (e) {
      if (!mounted) return;
      // A hard-verify server blocks sign-in until the code is entered. Land the
      // reader on the code form instead of showing a dead-end error.
      if (e.status == 403 &&
          e.message.toLowerCase().contains('verify')) {
        setState(() {
          _verifying = true;
          _loading = false;
        });
        return;
      }
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(e.message)));
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted && !_verifying) setState(() => _loading = false);
    }
  }

  Future<void> _verify() async {
    final code = _code.text.trim();
    if (code.length < 4) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Enter the 6-digit code from your email')),
      );
      return;
    }
    setState(() => _loading = true);
    try {
      await Api.verifyEmail(_email.text.trim(), code);
      if (!mounted) return;
      Navigator.pop(context);
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Email verified — welcome to Syncourse')),
      );
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _resend() async {
    setState(() => _resendBusy = true);
    try {
      await Api.resendVerification(_email.text.trim());
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('A fresh code is on its way')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('$e')));
      }
    } finally {
      if (mounted) setState(() => _resendBusy = false);
    }
  }

  Future<void> _forgotPassword() async {
    final changed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      backgroundColor: AppColors.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (_) => _ResetPasswordSheet(initialEmail: _email.text.trim()),
    );
    if (changed == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Password updated — you can sign in now')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
          title: Text(_verifying
              ? 'Verify your email'
              : _register
                  ? 'Create account'
                  : 'Sign in')),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(24),
        child: _verifying ? _verifyForm() : _authForm(),
      ),
    );
  }

  Widget _verifyForm() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Icon(Icons.mark_email_unread_outlined,
            size: 64, color: AppColors.accent),
        const SizedBox(height: 10),
        const Text(
          'Check your email',
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 6),
        Text(
          'We sent a 6-digit code to ${_email.text.trim()}. Enter it below to finish setting up your account.',
          textAlign: TextAlign.center,
          style: const TextStyle(color: AppColors.muted, fontSize: 13),
        ),
        const SizedBox(height: 22),
        TextField(
          controller: _code,
          keyboardType: TextInputType.number,
          textAlign: TextAlign.center,
          maxLength: 6,
          style: const TextStyle(fontSize: 22, letterSpacing: 6),
          decoration: const InputDecoration(
            labelText: 'Verification code',
            border: OutlineInputBorder(),
            counterText: '',
          ),
        ),
        const SizedBox(height: 18),
        FilledButton(
          onPressed: _loading ? null : _verify,
          child: _loading
              ? const SizedBox(
                  height: 20,
                  width: 20,
                  child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('Verify email'),
        ),
        const SizedBox(height: 8),
        TextButton(
          onPressed: _resendBusy ? null : _resend,
          child: Text(_resendBusy ? 'Sending…' : 'Resend the code'),
        ),
        TextButton(
          onPressed: () => setState(() => _verifying = false),
          child: const Text('Use a different email'),
        ),
      ],
    );
  }

  Widget _authForm() {
    return Form(
      key: _formKey,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
              const Icon(Icons.school, size: 64, color: AppColors.accent),
              const SizedBox(height: 8),
              const Text(
                'Syncourse',
                textAlign: TextAlign.center,
                style: TextStyle(
                    fontSize: 26,
                    fontWeight: FontWeight.w800,
                    letterSpacing: -0.5),
              ),
              const SizedBox(height: 4),
              const Text(
                'One account across web, app and Telegram',
                textAlign: TextAlign.center,
                style: TextStyle(color: AppColors.muted, fontSize: 13),
              ),
              const SizedBox(height: 24),
              if (_register) ...[
                TextFormField(
                  controller: _name,
                  decoration: const InputDecoration(
                      labelText: 'Name', border: OutlineInputBorder()),
                  validator: (v) =>
                      (v == null || v.isEmpty) ? 'Enter your name' : null,
                ),
                const SizedBox(height: 12),
              ],
              TextFormField(
                controller: _email,
                decoration: const InputDecoration(
                    labelText: 'Email', border: OutlineInputBorder()),
                keyboardType: TextInputType.emailAddress,
                validator: (v) => (v == null || !v.contains('@'))
                    ? 'Enter a valid email'
                    : null,
              ),
              const SizedBox(height: 12),
              TextFormField(
                controller: _password,
                decoration: const InputDecoration(
                    labelText: 'Password (min 8 chars)',
                    border: OutlineInputBorder()),
                obscureText: true,
                validator: (v) => (v == null || v.length < 8)
                    ? 'At least 8 characters'
                    : null,
              ),
              const SizedBox(height: 20),
              if (!_register)
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton(
                    onPressed: _forgotPassword,
                    child: const Text('Forgot password?'),
                  ),
                ),
              FilledButton(
                onPressed: _loading ? null : _submit,
                child: _loading
                    ? const SizedBox(
                        height: 20,
                        width: 20,
                        child: CircularProgressIndicator(strokeWidth: 2))
                    : Text(_register ? 'Create account' : 'Sign in'),
              ),
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: _googleBusy
                    ? null
                    : _googleEnabled == true
                        ? _startGoogle
                        : _googleUnavailable,
                icon: const Icon(Icons.g_mobiledata, size: 26),
                label: Text(
                    _googleBusy ? 'Opening Google…' : 'Continue with Google'),
              ),
              const SizedBox(height: 8),
              OutlinedButton.icon(
                onPressed: _githubBusy
                    ? null
                    : _githubEnabled == true
                        ? _startGithub
                        : _githubUnavailable,
                icon: const Icon(Icons.code, size: 20),
                label: Text(
                    _githubBusy ? 'Opening GitHub…' : 'Continue with GitHub'),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: () => setState(() => _register = !_register),
                child: Text(_register
                    ? 'Already have an account? Sign in'
                    : 'New here? Create an account'),
              ),
            ],
          ),
        );
  }
}

/// Three-step password reset: email → 6-digit code → new password. Mirrors the
/// web's reset panel; the code and reset token never touch the device's disk.
class _ResetPasswordSheet extends StatefulWidget {
  const _ResetPasswordSheet({required this.initialEmail});
  final String initialEmail;

  @override
  State<_ResetPasswordSheet> createState() => _ResetPasswordSheetState();
}

class _ResetPasswordSheetState extends State<_ResetPasswordSheet> {
  late final _email = TextEditingController(text: widget.initialEmail);
  final _code = TextEditingController();
  final _password = TextEditingController();
  int _step = 0;
  bool _busy = false;
  String? _error;
  String? _token;

  @override
  void dispose() {
    _email.dispose();
    _code.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() work) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await work();
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _send() async {
    final email = _email.text.trim();
    if (!email.contains('@')) {
      setState(() => _error = 'Enter a valid email');
      return;
    }
    await _run(() async {
      await Api.forgotPassword(email);
      if (mounted) setState(() => _step = 1);
    });
  }

  Future<void> _verifyCode() async {
    final code = _code.text.trim();
    if (code.length < 4) {
      setState(() => _error = 'Enter the code from your email');
      return;
    }
    await _run(() async {
      final token = await Api.verifyReset(_email.text.trim(), code);
      if (mounted) {
        setState(() {
          _token = token;
          _step = 2;
        });
      }
    });
  }

  Future<void> _setPassword() async {
    final password = _password.text;
    if (password.length < 8) {
      setState(() => _error = 'At least 8 characters');
      return;
    }
    await _run(() async {
      await Api.resetPassword(_token!, password);
      // A successful reset is a good moment to sign in, but a hard-verify
      // server may still refuse; the reader can sign in manually either way.
      try {
        await Api.login(_email.text.trim(), password);
      } catch (_) {}
      if (mounted) Navigator.pop(context, true);
    });
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.viewInsetsOf(context).bottom;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.fromLTRB(20, 18, 20, 22 + bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('Reset your password',
                style: TextStyle(fontSize: 19, fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(
              _step == 0
                  ? 'We will email you a 6-digit code.'
                  : _step == 1
                      ? 'Enter the code sent to ${_email.text.trim()}.'
                      : 'Choose a new password for your account.',
              style: const TextStyle(fontSize: 12, color: AppColors.dim),
            ),
            const SizedBox(height: 16),
            if (_step == 0)
              TextField(
                controller: _email,
                keyboardType: TextInputType.emailAddress,
                decoration: const InputDecoration(
                    labelText: 'Email', border: OutlineInputBorder()),
              )
            else if (_step == 1)
              TextField(
                controller: _code,
                keyboardType: TextInputType.number,
                textAlign: TextAlign.center,
                maxLength: 6,
                style: const TextStyle(fontSize: 20, letterSpacing: 5),
                decoration: const InputDecoration(
                  labelText: '6-digit code',
                  border: OutlineInputBorder(),
                  counterText: '',
                ),
              )
            else
              TextField(
                controller: _password,
                obscureText: true,
                decoration: const InputDecoration(
                    labelText: 'New password (min 8 chars)',
                    border: OutlineInputBorder()),
              ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              Text(_error!,
                  style: const TextStyle(fontSize: 12, color: Colors.redAccent)),
            ],
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _busy
                  ? null
                  : _step == 0
                      ? _send
                      : _step == 1
                          ? _verifyCode
                          : _setPassword,
              child: _busy
                  ? const SizedBox(
                      height: 20,
                      width: 20,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : Text(_step == 0
                      ? 'Send code'
                      : _step == 1
                          ? 'Verify code'
                          : 'Set new password'),
            ),
            if (_step == 1)
              TextButton(
                onPressed: _busy ? null : _send,
                child: const Text('Resend the code'),
              ),
          ],
        ),
      ),
    );
  }
}
