import Link from "next/link";
import { ArrowRight, Mail, MessageCircle, Send } from "lucide-react";

const SUPPORT_EMAIL = "support@syncourse.app";

/**
 * A real support destination.
 *
 * The footer used to send "Contact support" to the terms page, which is not
 * support at all. These are the three channels that actually reach a person:
 * email, the bot, and the community channel.
 */
export default function SupportPage() {
  return (
    <main className="page">
      <div className="page-head">
        <div className="page-head__main">
          <span className="eyebrow">Help</span>
          <h1 className="display page-head__title">Contact support</h1>
          <p className="muted" style={{ maxWidth: 620 }}>
            Payments, Premium access, a broken download, or a file that looks wrong — tell us what
            happened and we will fix it. Include the course or resource link when you can.
          </p>
        </div>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 14 }}>
        <a href={`mailto:${SUPPORT_EMAIL}`} className="dark-panel dark-panel--pad" style={{ display: "block" }}>
          <Mail size={20} className="rating" />
          <h2 style={{ fontSize: 16, margin: "12px 0 4px" }}>Email us</h2>
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>{SUPPORT_EMAIL}</p>
          <span className="btn" style={{ marginTop: 14, display: "inline-flex" }}>
            Write an email <ArrowRight size={13} />
          </span>
        </a>

        <a
          href="https://t.me/syncourse_bot"
          target="_blank"
          rel="noreferrer"
          className="dark-panel dark-panel--pad"
          style={{ display: "block" }}
        >
          <Send size={20} className="rating" />
          <h2 style={{ fontSize: 16, margin: "12px 0 4px" }}>Telegram bot</h2>
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>@syncourse_bot</p>
          <span className="btn" style={{ marginTop: 14, display: "inline-flex" }}>
            Open the bot <ArrowRight size={13} />
          </span>
        </a>

        <a
          href="https://t.me/syncourse1"
          target="_blank"
          rel="noreferrer"
          className="dark-panel dark-panel--pad"
          style={{ display: "block" }}
        >
          <MessageCircle size={20} className="rating" />
          <h2 style={{ fontSize: 16, margin: "12px 0 4px" }}>Community channel</h2>
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>Updates, new packs and announcements</p>
          <span className="btn" style={{ marginTop: 14, display: "inline-flex" }}>
            Join @syncourse1 <ArrowRight size={13} />
          </span>
        </a>
      </div>

      <div className="dark-panel dark-panel--pad" style={{ marginTop: 18 }}>
        <h2 style={{ fontSize: 15, margin: "0 0 8px" }}>Before you write</h2>
        <ul className="muted" style={{ fontSize: 13, lineHeight: 1.7, margin: 0, paddingLeft: 18 }}>
          <li>
            Premium access follows your account, not the device. Sign in on the account that paid,
            then connect Telegram from <Link href="/me">your account page</Link>.
          </li>
          <li>
            Bot downloads need a linked Telegram account. If the bot asks you to connect, use the
            one-time link on <Link href="/me">/me</Link>.
          </li>
          <li>
            A pack that is still being checked for the uploader&apos;s ads is held briefly. The bot
            says so instead of sending an unclean file; try again in a few minutes.
          </li>
        </ul>
      </div>
    </main>
  );
}
