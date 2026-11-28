/**
 * `/publishers/[slug]` — the website's publisher URL for an organization.
 *
 * Publishers and channels are one catalogue record, so this route renders the
 * organization screen rather than a second copy of it. Keeping the alias means
 * a shared publisher link opens in the app instead of the not-found screen.
 */
export { default } from "../organizations/[slug]";
