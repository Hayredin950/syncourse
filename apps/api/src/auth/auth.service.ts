import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { createHash, randomInt } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { RegisterDto } from './dto';
import { googleProfileFromClaims, type GoogleIdClaims } from './google-id-token';

interface GoogleProfile {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
  email_verified?: boolean;
}

interface GithubProfile {
  id: number;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string | null;
  emailVerified?: boolean;
}

/** A verification code is valid for 15 minutes. */
const VERIFY_TTL_MS = 15 * 60 * 1000;
/** Max wrong attempts before the code is invalidated. */
const MAX_VERIFY_ATTEMPTS = 5;
/** Minimum gap between resend requests. */
const RESEND_MIN_MS = 60 * 1000;
/**
 * Password brute-force protection. Per-IP throttling alone cannot stop a
 * distributed attempt against one address, so the account itself is locked
 * after this many consecutive wrong passwords. The counter lives in the
 * database, which means a redeploy does not hand an attacker a fresh budget.
 */
const MAX_LOGIN_FAILURES = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

/**
 * Compared against when the email has no account or no password. Without a
 * real bcrypt round the unknown-user path returned in ~1 ms while a wrong
 * password took ~70 ms, which was a reliable oracle for "does this address
 * have a password account?".
 */
const DUMMY_PASSWORD_HASH = '$2a$10$/8tGDtt0VYgziX46XYYRA.ffoQf3Ka4LJSa.GYWJtQtmKee/Fqz4S';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly email: EmailService,
    private readonly config: ConfigService,
  ) {}

  private get googleClientId() {
    return this.config.get<string>('GOOGLE_CLIENT_ID', '');
  }

  private get googleClientSecret() {
    return this.config.get<string>('GOOGLE_CLIENT_SECRET', '');
  }

  private get googleRedirectUri() {
    return this.config.get<string>('GOOGLE_REDIRECT_URI', '');
  }

  // Both halves live in Vercel Production/Preview; until they are set the
  // clients hide the button instead of promising a flow that cannot start.
  private get githubClientId() {
    return this.config.get<string>('GITHUB_CLIENT_ID', '');
  }

  private get githubClientSecret() {
    return this.config.get<string>('GITHUB_CLIENT_SECRET', '');
  }

  private get githubRedirectUri() {
    return this.config.get<string>('GITHUB_REDIRECT_URI', '');
  }

  /** What the clients are allowed to promise. Both halves are needed. */
  providers() {
    return {
      google: Boolean(this.googleClientId && this.googleClientSecret),
      github: Boolean(this.githubClientId && this.githubClientSecret),
      // Public by design: the Android app needs it as `serverClientId` for the
      // native account picker. It is already embedded in every web sign-in URL.
      googleClientId: this.googleClientId || null,
    };
  }

  /** Build the Google consent URL. `state` carries where the browser bounces back after auth. */
  googleAuthUrl(redirect: string) {
    const clientId = this.googleClientId;
    if (!clientId) throw new BadRequestException('Google sign-in is not configured');
    const state = Buffer.from(JSON.stringify({ redirect })).toString('base64url');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.googleRedirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'online',
      prompt: 'select_account',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  /** Exchange a Google auth code and sign the user in. Used by the web redirect flow. */
  async googleCallback(code: string, state: string) {
    let redirect = '';
    try {
      const parsed = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
      redirect = typeof parsed.redirect === 'string' ? parsed.redirect : '';
    } catch {
      redirect = '';
    }
    const profile = await this.exchangeGoogleCode(code, this.googleRedirectUri);
    const auth = await this.upsertGoogleUser(profile);
    const token = this.signToken(auth.user, auth.sessionId);
    return { redirect, token };
  }

  /** Exchange a Google auth code and return the auth payload directly (mobile flow). */
  async googleExchange(code: string, redirectUri: string) {
    const profile = await this.exchangeGoogleCode(code, redirectUri || this.googleRedirectUri);
    const auth = await this.upsertGoogleUser(profile);
    const token = this.signToken(auth.user, auth.sessionId);
    return { accessToken: token, user: auth.user };
  }

  /**
   * Native Google sign-in: the Android account picker returns an ID token and
   * the browser is never opened. Google's tokeninfo endpoint checks the
   * signature and expiry; the audience must be this app's Web client id.
   */
  async googleIdToken(idToken: string) {
    if (!this.googleClientId) {
      throw new BadRequestException('Google sign-in is not configured');
    }
    let claims: GoogleIdClaims;
    try {
      const res = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
        { signal: AbortSignal.timeout(5000) },
      );
      if (!res.ok) throw new Error('rejected');
      claims = (await res.json()) as GoogleIdClaims;
    } catch {
      throw new UnauthorizedException('Google rejected the sign-in token');
    }
    const profile = googleProfileFromClaims(claims, this.googleClientId);
    if (!profile) throw new UnauthorizedException('Google rejected the sign-in token');
    const auth = await this.upsertGoogleUser(profile);
    const token = this.signToken(auth.user, auth.sessionId);
    return { accessToken: token, user: auth.user };
  }

  private async exchangeGoogleCode(code: string, redirectUri: string): Promise<GoogleProfile> {
    if (!this.googleClientId || !this.googleClientSecret) {
      throw new BadRequestException('Google sign-in is not configured');
    }
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: this.googleClientId,
        client_secret: this.googleClientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
    });
    if (!tokenRes.ok) {
      throw new UnauthorizedException('Google rejected the authorization code');
    }
    const tokens = (await tokenRes.json()) as { access_token: string };
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    });
    if (!infoRes.ok) throw new UnauthorizedException('Could not fetch Google profile');
    return (await infoRes.json()) as GoogleProfile;
  }

  private async upsertGoogleUser(profile: GoogleProfile) {
    const email = (profile.email || '').toLowerCase();
    if (!email) throw new UnauthorizedException('Google account has no email');
    let user = await this.prisma.user.findUnique({ where: { googleId: profile.sub } });
    if (!user) user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          googleId: user.googleId || profile.sub,
          name: user.name || profile.name || email.split('@')[0],
          avatarUrl: user.avatarUrl || profile.picture || null,
          isVerified: user.isVerified || profile.email_verified === true,
        },
      });
    } else {
      const username = await this.uniqueUsername(profile.name || email.split('@')[0]);
      user = await this.prisma.user.create({
        data: {
          name: profile.name || email.split('@')[0],
          username,
          email,
          googleId: profile.sub,
          avatarUrl: profile.picture || null,
          isVerified: profile.email_verified === true,
        },
      });
    }
    const session = await this.openSession(user.id, 'google-oauth');
    return { user: this.publicUser(user), raw: user, sessionId: session.id };
  }

  // ---------------------------------------------------------------
  // GitHub — developers and contributors. `read:user user:email` only, never
  // a repo scope: this sign-in must not be able to read anyone's code.
  // ---------------------------------------------------------------

  /** Build the GitHub consent URL. Same `state` contract as Google. */
  githubAuthUrl(redirect: string) {
    const clientId = this.githubClientId;
    if (!clientId) throw new BadRequestException('GitHub sign-in is not configured');
    const state = Buffer.from(JSON.stringify({ redirect })).toString('base64url');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: this.githubRedirectUri,
      scope: 'read:user user:email',
      allow_signup: 'true',
      state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async githubCallback(code: string, state: string) {
    let redirect = '';
    try {
      const parsed = JSON.parse(Buffer.from(state, 'base64url').toString('utf8'));
      redirect = typeof parsed.redirect === 'string' ? parsed.redirect : '';
    } catch {
      redirect = '';
    }
    const profile = await this.exchangeGithubCode(code, this.githubRedirectUri);
    const auth = await this.upsertGithubUser(profile);
    const token = this.signToken(auth.user, auth.sessionId);
    return { redirect, token };
  }

  async githubExchange(code: string, redirectUri: string) {
    const profile = await this.exchangeGithubCode(code, redirectUri || this.githubRedirectUri);
    const auth = await this.upsertGithubUser(profile);
    const token = this.signToken(auth.user, auth.sessionId);
    return { accessToken: token, user: auth.user };
  }

  private async exchangeGithubCode(code: string, redirectUri: string): Promise<GithubProfile> {
    if (!this.githubClientId || !this.githubClientSecret) {
      throw new BadRequestException('GitHub sign-in is not configured');
    }
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        code,
        client_id: this.githubClientId,
        client_secret: this.githubClientSecret,
        redirect_uri: redirectUri,
      }),
    });
    if (!tokenRes.ok) throw new UnauthorizedException('GitHub rejected the authorization code');
    const tokens = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokens.access_token) throw new UnauthorizedException('GitHub rejected the authorization code');

    const headers = {
      Authorization: `Bearer ${tokens.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'syncourse',
    };
    const infoRes = await fetch('https://api.github.com/user', { headers });
    if (!infoRes.ok) throw new UnauthorizedException('Could not fetch the GitHub profile');
    const info = (await infoRes.json()) as {
      id: number;
      login: string;
      name: string | null;
      email: string | null;
      avatar_url: string | null;
    };

    let email = info.email ?? null;
    let emailVerified = false;
    if (!email) {
      // A private email is hidden from /user, not from /user/emails. Prefer a
      // verified primary address; never trust an unverified one.
      const mailRes = await fetch('https://api.github.com/user/emails', { headers });
      if (mailRes.ok) {
        const mails = (await mailRes.json()) as {
          email: string;
          primary: boolean;
          verified: boolean;
        }[];
        const best =
          mails.find((m) => m.primary && m.verified) ??
          mails.find((m) => m.verified) ??
          null;
        if (best) {
          email = best.email;
          emailVerified = true;
        }
      }
    } else {
      emailVerified = true;
    }

    return {
      id: info.id,
      login: info.login,
      name: info.name,
      email,
      avatar_url: info.avatar_url,
      emailVerified,
    };
  }

  private async upsertGithubUser(profile: GithubProfile) {
    const email = (profile.email || '').toLowerCase();
    if (!email) throw new UnauthorizedException('GitHub account has no verified email');
    const githubId = String(profile.id);
    let user = await this.prisma.user.findUnique({ where: { githubId } });
    if (!user) user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      user = await this.prisma.user.update({
        where: { id: user.id },
        data: {
          githubId: user.githubId || githubId,
          name: user.name || profile.name || profile.login || email.split('@')[0],
          avatarUrl: user.avatarUrl || profile.avatar_url || null,
          isVerified: user.isVerified || profile.emailVerified === true,
        },
      });
    } else {
      const username = await this.uniqueUsername(profile.name || profile.login || email.split('@')[0]);
      user = await this.prisma.user.create({
        data: {
          name: profile.name || profile.login || email.split('@')[0],
          username,
          email,
          githubId,
          avatarUrl: profile.avatar_url || null,
          isVerified: profile.emailVerified === true,
        },
      });
    }
    const session = await this.openSession(user.id, 'github-oauth');
    return { user: this.publicUser(user), raw: user, sessionId: session.id };
  }

  /** A free username from a display name, bounded so the column cannot overflow. */
  private async uniqueUsername(raw: string) {
    const base = raw
      .toLowerCase()
      .replace(/[^a-z0-9_.]/g, '')
      .slice(0, 20) || 'user';
    let username = base;
    let n = 1;
    while (await this.prisma.user.findUnique({ where: { username } })) {
      username = `${base}${n++}`;
      if (n > 50) username = `user${Date.now().toString(36)}`;
    }
    return username;
  }

  /**
   * Open the session a new token is bound to, and retire the oldest ones.
   *
   * Verification retries, repeated logins and Google sign-ins each used to add
   * a row forever. Keeping the ten newest active sessions bounds the table, and
   * marking the rest inactive means the guard revokes those tokens immediately
   * instead of leaving a growing pile of valid ones behind.
   */
  private async openSession(userId: string, device: string) {
    // A banned or suspended account must not receive a new token from any
    // sign-in path (password, verification, Google, GitHub). The interceptor on
    // the account page also deactivates existing sessions, but a suspended
    // reader who kept a tab open would otherwise be able to sign in again.
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { bannedAt: true, bannedReason: true, suspendedAt: true, suspendedReason: true },
    });
    if (!account) throw new UnauthorizedException('User not found');
    if (account.bannedAt) {
      throw new ForbiddenException(
        account.bannedReason
          ? `This account is banned: ${account.bannedReason}`
          : 'This account is banned. Contact support if you believe this is a mistake.',
      );
    }
    if (account.suspendedAt) {
      throw new ForbiddenException(
        account.suspendedReason
          ? `This account is suspended: ${account.suspendedReason}`
          : 'This account is suspended. Contact support if you believe this is a mistake.',
      );
    }
    const session = await this.prisma.session.create({
      data: { userId, device, ip: 'n/a', active: true },
    });
    const stale = await this.prisma.session.findMany({
      where: { userId, active: true },
      orderBy: { createdAt: 'desc' },
      skip: 10,
      select: { id: true },
    });
    if (stale.length > 0) {
      await this.prisma.session.updateMany({
        where: { id: { in: stale.map((s) => s.id) } },
        data: { active: false },
      });
    }
    return session;
  }

  private signToken(user: { id: string; email: string; username: string }, sessionId: string) {
    // `sid` is what makes revocation real: the guard refuses a token whose
    // session row is missing or inactive.
    return this.jwt.sign({ sub: user.id, email: user.email, username: user.username, sid: sessionId });
  }

  private publicUser(user: {
    id: string;
    name: string;
    username: string;
    email: string;
    avatarUrl: string | null;
    gender: string | null;
    isVerified: boolean;
    planType: string;
    planExpiresAt: Date | null;
    telegramId?: bigint | null;
    telegramUsername: string | null;
    isStaff: boolean;
  }) {
    return {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      avatarUrl: user.avatarUrl,
      gender: user.gender,
      isVerified: user.isVerified,
      planType: user.planType,
      planExpiresAt: user.planExpiresAt,
      // A username alone is unverified; only the numeric link counts.
      telegramLinked: user.telegramId != null,
      telegramUsername: user.telegramId != null ? user.telegramUsername : null,
      isStaff: user.isStaff,
    };
  }

  async register(dto: RegisterDto) {
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ email: dto.email }, { username: dto.username }] },
    });
    if (existing) {
      throw new ConflictException('Email or username already registered');
    }
    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.prisma.user.create({
      data: {
        name: dto.name,
        username: dto.username,
        email: dto.email.toLowerCase(),
        passwordHash,
        isVerified: false,
      },
    });

    const code = this.newVerificationCode();
    await this.prisma.user.update({
      where: { id: user.id },
      data: { verifyCode: code, verifyExpiresAt: new Date(Date.now() + VERIFY_TTL_MS), verifySentAt: new Date() },
    });

    const sent = await this.email.sendVerificationCode(user.email, user.name, code);
    if (!sent.sent) {
      // Email is not configured (BREVO_API_KEY missing) or the send failed.
      //
      // In development the previous fallback — auto-verify — is convenient and
      // harmless. In production it silently skipped verification for every
      // account whenever the mailer had a bad minute, which defeated the whole
      // point of the code. Production keeps the account unverified and the
      // stored code intact; `resend-verification` can retry the send.
      if (process.env.NODE_ENV !== 'production') {
        await this.prisma.user.update({
          where: { id: user.id },
          data: { isVerified: true, verifyCode: null, verifyExpiresAt: null, verifyAttempts: 0, verifySentAt: null },
        });
        const session = await this.openSession(user.id, 'registration');
        return this.buildAuthResponse(user, session.id);
      }
      return {
        requiresVerification: true,
        email: user.email.toLowerCase(),
        emailSent: false,
        message: 'Your account was created, but the verification email could not be sent. Use "resend code" to try again.',
      };
    }

    return { requiresVerification: true, email: user.email.toLowerCase() };
  }

  async login(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user || !user.passwordHash) {
      // Burn the same bcrypt time as a real check so response latency does not
      // reveal whether the address exists / has a password.
      await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
      throw new UnauthorizedException('Invalid credentials');
    }
    if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
      const minutes = Math.max(1, Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60_000));
      throw new HttpException(
        `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) {
      const failures = user.loginFailures + 1;
      const locked = failures >= MAX_LOGIN_FAILURES;
      await this.prisma.user.update({
        where: { id: user.id },
        data: locked
          ? { loginFailures: 0, lockedUntil: new Date(Date.now() + LOGIN_LOCK_MS) }
          : { loginFailures: failures },
      });
      if (locked) {
        throw new HttpException(
          'Too many failed attempts. Try again in 15 minutes.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new UnauthorizedException('Invalid credentials');
    }
    if (!user.isVerified) {
      throw new ForbiddenException(
        'Please verify your email first — check your inbox for the 6-digit code.',
      );
    }
    // A correct password clears an expired lock and the failure count.
    if (user.loginFailures || user.lockedUntil) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { loginFailures: 0, lockedUntil: null },
      });
    }
    const session = await this.openSession(user.id, 'login');
    return this.buildAuthResponse(user, session.id);
  }

  /** Confirm a registration with the emailed 6-digit code, then sign in. */
  async verify(email: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (!user) throw new BadRequestException('No account found for that email.');
    // Never mint a token for an already-verified account from this endpoint:
    // the code is not checked for verified users, so returning one here let
    // anyone who knew an email address sign in as that account with any
    // six-digit code. Verified users sign in through /auth/login instead.
    if (user.isVerified) {
      throw new BadRequestException('That account is already verified — sign in instead.');
    }
    if (!user.verifyCode) {
      throw new BadRequestException('No verification code is pending — request a new one.');
    }
    if (user.verifyExpiresAt && user.verifyExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('That code has expired — request a new one.');
    }
    if (user.verifyAttempts >= MAX_VERIFY_ATTEMPTS) {
      throw new BadRequestException('Too many wrong attempts — request a new code.');
    }
    const clean = code.trim().replace(/\D/g, '');
    if (clean !== user.verifyCode) {
      const attempts = user.verifyAttempts + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { verifyAttempts: attempts, ...(attempts >= MAX_VERIFY_ATTEMPTS ? { verifyCode: null } : {}) },
      });
      throw new BadRequestException(`Wrong code — ${MAX_VERIFY_ATTEMPTS - attempts} attempts left.`);
    }
    const verified = await this.prisma.user.update({
      where: { id: user.id },
      data: { isVerified: true, verifyCode: null, verifyExpiresAt: null, verifyAttempts: 0, verifySentAt: null },
    });
    const session = await this.openSession(user.id, 'verify');
    return this.buildAuthResponse(verified, session.id);
  }

  /** Re-send the verification code, rate-limited to one per minute. */
  async resendVerification(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    // Never reveal whether the account exists.
    if (!user || user.isVerified) return { sent: true };
    if (user.verifySentAt && Date.now() - user.verifySentAt.getTime() < RESEND_MIN_MS) {
      throw new HttpException('Wait a minute before requesting another code.', HttpStatus.TOO_MANY_REQUESTS);
    }
    const code = this.newVerificationCode();
    const sent = await this.email.sendVerificationCode(user.email, user.name, code);
    if (!sent.sent) {
      throw new ServiceUnavailableException('Could not send the code right now — please try again.');
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        verifyCode: code,
        verifyExpiresAt: new Date(Date.now() + VERIFY_TTL_MS),
        verifySentAt: new Date(),
        verifyAttempts: 0,
      },
    });
    return { sent: true };
  }

  private newVerificationCode(): string {
    // Math.random is not a CSPRNG: its output stream is predictable once a
    // handful of values are observed. Use the OS entropy source.
    return String(randomInt(100000, 1000000));
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');
    return {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      avatarUrl: user.avatarUrl,
      gender: user.gender,
      isVerified: user.isVerified,
      planType: user.planType,
      planExpiresAt: user.planExpiresAt,
      telegramLinked: user.telegramId != null,
      telegramUsername: user.telegramId != null ? user.telegramUsername : null,
      isStaff: user.isStaff,
      hasGoogle: !!user.googleId,
      hasGithub: !!user.githubId,
      hasPassword: !!user.passwordHash,
      yearOfStudy: user.yearOfStudy,
      department: user.department,
      university: user.university,
    };
  }

  /**
   * Forgot-password, step 1: email a 6-digit code.
   *
   * Replaces the old magic-link flow. Typing a code is far more reliable than a
   * link tap, especially on phones where the link often lands in spam — and it
   * works identically on web, mobile and the bot, none of which can rely on the
   * user opening a browser at the right moment.
   *
   * The response never reveals whether the account exists, and never says the
   * mail was sent when it wasn't: `sent` reflects the real outcome, while
   * `message` stays constant either way.
   */
  async forgotPassword(email: string) {
    const message = 'If that account exists, a 6-digit code is on its way.';
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    // No password hash means a Google/Telegram-only account: nothing to reset.
    // Answer exactly like a real send — returning `sent: false` here told an
    // unauthenticated caller which addresses have accounts.
    if (!user || !user.passwordHash) return { sent: true, message };

    if (user.resetSentAt && Date.now() - user.resetSentAt.getTime() < RESEND_MIN_MS) {
      throw new HttpException(
        'Wait a minute before requesting another code.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = this.newVerificationCode();
    const sent = await this.email.sendResetCode(user.email, user.name, code);
    if (!sent.sent) {
      // Storing a code nobody can read would strand the user on the code screen.
      throw new ServiceUnavailableException('Could not send the code right now — please try again.');
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        resetCode: code,
        resetExpiresAt: new Date(Date.now() + VERIFY_TTL_MS),
        resetSentAt: new Date(),
        resetAttempts: 0,
      },
    });
    return { sent: true, message };
  }

  /**
   * Forgot-password, step 2: trade the emailed code for a short-lived token.
   *
   * The code is burned here, so it cannot be replayed; the returned token is the
   * only thing that can set the new password, and only for the next 15 minutes.
   */
  async verifyResetCode(email: string, code: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    const invalid = () => new BadRequestException('That code is invalid or has expired.');
    if (!user || !user.resetCode) throw invalid();
    if (user.resetExpiresAt && user.resetExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException('That code has expired — request a new one.');
    }
    if (user.resetAttempts >= MAX_VERIFY_ATTEMPTS) {
      throw new BadRequestException('Too many wrong attempts — request a new code.');
    }
    const clean = code.trim().replace(/\D/g, '');
    if (clean !== user.resetCode) {
      const attempts = user.resetAttempts + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: { resetAttempts: attempts, ...(attempts >= MAX_VERIFY_ATTEMPTS ? { resetCode: null } : {}) },
      });
      throw new BadRequestException(`Wrong code — ${MAX_VERIFY_ATTEMPTS - attempts} attempts left.`);
    }
    await this.prisma.user.update({
      where: { id: user.id },
      data: { resetCode: null, resetExpiresAt: null, resetAttempts: 0 },
    });
    const resetToken = this.jwt.sign(
      // `pv` binds the token to the password it was issued against, which makes it
      // single-use: the moment step 3 changes the hash, the token stops verifying.
      { sub: user.id, purpose: 'reset', pv: this.passwordFingerprint(user.passwordHash) },
      { expiresIn: '15m' },
    );
    return { verified: true, resetToken };
  }

  /**
   * Short, non-reversible stamp of a password hash, for the `pv` claim above.
   * A JWT payload is readable by anyone holding the token, so the hash itself
   * must never go in there.
   */
  private passwordFingerprint(passwordHash: string | null): string {
    return createHash('sha256').update(passwordHash ?? '').digest('hex').slice(0, 16);
  }

  /**
   * Forgot-password, step 3: set the new password.
   *
   * Takes the token from step 2. Unchanged from the link-based flow on purpose —
   * old reset links that are still in flight keep working.
   */
  async resetPassword(token: string, password: string) {
    let payload: { sub?: string; purpose?: string; pv?: string };
    try {
      payload = this.jwt.verify(token);
    } catch {
      throw new BadRequestException('That reset session is invalid or has expired — start again.');
    }
    if (payload.purpose !== 'reset' || !payload.sub) {
      throw new BadRequestException('That reset session is invalid or has expired — start again.');
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user) throw new BadRequestException('That account no longer exists.');
    // Tokens minted by the code flow carry `pv` and are single-use. Older
    // magic-link tokens have no `pv`; those still work until they expire.
    if (payload.pv && payload.pv !== this.passwordFingerprint(user.passwordHash)) {
      throw new BadRequestException('That reset session has already been used — start again.');
    }
    const passwordHash = await bcrypt.hash(password, 10);
    await this.prisma.user.update({
      where: { id: user.id },
      // Clear the whole reset trail so the next request isn't rate-limited by
      // the one that just succeeded.
      data: { passwordHash, resetCode: null, resetExpiresAt: null, resetAttempts: 0, resetSentAt: null },
    });
    await this.prisma.session.updateMany({ where: { userId: user.id }, data: { active: false } });
    return { reset: true };
  }

  /** Link a Telegram username so bot downloads can be tracked to the account. */
  async linkTelegram(userId: string, telegramUsername: string) {
    const username = telegramUsername.trim().replace(/^@/, '');
    if (!username) throw new BadRequestException('Telegram username is required');
    await this.prisma.user.update({ where: { id: userId }, data: { telegramUsername: username } });
    return { linked: true, telegramUsername: username };
  }

  private buildAuthResponse(
    user: {
      id: string;
      email: string;
      username: string;
      name: string;
      planType: string;
      planExpiresAt: Date | null;
    },
    sessionId: string,
  ) {
    const token = this.signToken(user, sessionId);
    return {
      accessToken: token,
      user: {
        id: user.id,
        name: user.name,
        username: user.username,
        email: user.email,
        planType: user.planType,
        planExpiresAt: user.planExpiresAt,
      },
    };
  }
}
