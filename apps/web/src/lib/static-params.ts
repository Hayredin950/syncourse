/**
 * Build-time helpers for static export of dynamic routes.
 *
 * The SPA fallback cannot resolve dynamic routes in the App Router, so every
 * real slug must exist as an exported file. These helpers fetch the live
 * slugs from the API at build time and fall back to a placeholder so the
 * build never fails when the API is unreachable.
 *
 * The placeholder is not optional, and not only for the unreachable case:
 * with `output: export` Next fails the build outright on an empty
 * `generateStaticParams()` ("at least one route must be generated"). So an
 * empty catalogue still has to export something. The cost is that
 * `/courses/course`, `/organizations/organization`, `/paths/path` and friends
 * answer 200 with the client-side empty state instead of a 404 — visible only
 * while a section has no rows, and cheaper than the alternative of failing
 * every build the moment a table is empty.
 */
const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

async function fetchJson(path: string): Promise<unknown> {
  const res = await fetch(`${API}/api${path}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`API ${res.status}`);
  return res.json();
}

/**
 * The API caps `limit` at 100 per page. Fetching a single page silently dropped
 * every course after the first 100 from the static export, so those URLs were
 * answered by the 404 fallback and cached for a week. Page through the whole
 * list instead of assuming the catalogue fits in one response.
 */
async function fetchAllSlugs(path: string): Promise<{ slug: string }[]> {
  const pageSize = 100;
  const out: { slug: string }[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const sep = path.includes("?") ? "&" : "?";
    const d = (await fetchJson(`${path}${sep}limit=${pageSize}&offset=${offset}`)) as {
      results?: { slug: string }[];
      total?: number;
    };
    const page = d.results ?? [];
    out.push(...page.map((r) => ({ slug: r.slug })));
    if (page.length < pageSize) break;
    if (typeof d.total === "number" && out.length >= d.total) break;
  }
  return out;
}

export async function courseSlugs(): Promise<{ slug: string }[]> {
  try {
    const slugs = await fetchAllSlugs("/courses");
    return slugs.length ? slugs : [{ slug: "course" }];
  } catch {
    return [{ slug: "course" }];
  }
}

export async function resourceSlugs(): Promise<{ slug: string }[]> {
  try {
    const slugs = await fetchAllSlugs("/resources");
    return slugs.length ? slugs : [{ slug: "resource" }];
  } catch {
    return [{ slug: "resource" }];
  }
}

export async function lecturerSlugs(): Promise<{ slug: string }[]> {
  try {
    const d = (await fetchJson("/lecturers")) as { results?: { slug: string }[] } | { slug: string }[];
    const arr = Array.isArray(d) ? d : (d.results ?? []);
    const slugs = arr.map((l) => ({ slug: l.slug }));
    return slugs.length ? slugs : [{ slug: "lecturer" }];
  } catch {
    return [{ slug: "lecturer" }];
  }
}

export async function organizationSlugs(): Promise<{ slug: string }[]> {
  try {
    const d = (await fetchJson("/organizations")) as { results?: { slug: string }[] } | { slug: string }[];
    const arr = Array.isArray(d) ? d : (d.results ?? []);
    const slugs = arr.map((o) => ({ slug: o.slug }));
    return slugs.length ? slugs : [{ slug: "organization" }];
  } catch {
    return [{ slug: "organization" }];
  }
}

export async function pathIds(): Promise<{ id: string }[]> {
  try {
    const d = (await fetchJson("/learning-paths")) as { id: string }[];
    const ids = d.map((p) => ({ id: p.id }));
    return ids.length ? ids : [{ id: "path" }];
  } catch {
    return [{ id: "path" }];
  }
}

export async function listIds(): Promise<{ id: string }[]> {
  try {
    const d = (await fetchJson("/lists")) as { results?: { id: string }[] } | { id: string }[];
    const arr = Array.isArray(d) ? d : (d.results ?? []);
    const ids = arr.map((l) => ({ id: l.id }));
    return ids.length ? ids : [{ id: "public" }];
  } catch {
    return [{ id: "public" }];
  }
}

export async function lessonParams(): Promise<{ slug: string; lessonId: string }[]> {
  try {
    const courses = await courseSlugs();
    const params: { slug: string; lessonId: string }[] = [];
    for (const { slug } of courses.slice(0, 30)) {
      try {
        const d = (await fetchJson(`/courses/${slug}`)) as { sections?: { lessons?: { id: string }[] }[] };
        for (const s of d.sections ?? []) {
          for (const l of s.lessons ?? []) params.push({ slug, lessonId: l.id });
        }
      } catch {
        // skip courses that fail individually
      }
    }
    return params.length ? params : [{ slug: "course", lessonId: "lesson" }];
  } catch {
    return [{ slug: "course", lessonId: "lesson" }];
  }
}
