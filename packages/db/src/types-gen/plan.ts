/**
 * The generated database types (src/database.types.ts): how they are made,
 * and how CI tells a stale copy from a current one. ./cli.ts applies the
 * verdict and sets the exit code; ./run.ts does the I/O. Any text the
 * generator or docker prints back is passed through redactSecrets before it
 * is shown: postgres-meta echoes a URL it cannot parse, password included.
 *
 * ONE GENERATOR, TWO CALLERS. `types:gen` (a developer, after writing a
 * migration) and `types:check` (CI's verify-db, on its own stack) both run
 * pgMetaRun's command, so for the same schema they print the same bytes; any
 * other pairing (the CLI's `gen types` in one place, a script in the other)
 * would differ in formatting and leave the check red forever.
 *
 * The generator is Supabase's own: postgres-meta's `dist/server/server.js`
 * with PG_META_GENERATE_TYPES set prints a types file and exits. That is
 * exactly what `supabase gen types typescript` runs, in the same image
 * (CLI 2.109.1, the version CI pins, uses postgres-meta v0.96.6:
 * apps/cli-go/pkg/config/templates/Dockerfile at tag v2.109.1) with the same
 * settings (apps/cli-go/internal/gen/types/types.go), except the schema list.
 */
import { mentionsProduction, PRODUCTION_SUPABASE_REF } from "../ci/target";

/**
 * postgres-meta at the version Supabase CLI 2.109.1 runs, pinned by digest (read 2026-11-13).
 * Moves with the CLI pin (.github/scripts/ci-supabase-cli.sh), as does POSTGRES_IMAGE below.
 * Run through pickImage, never by this name directly: IMAGE_REGISTRIES says why.
 */
export const PG_META_IMAGE =
  "public.ecr.aws/supabase/postgres-meta:v0.96.6@sha256:a84cc713585eea7b401e4a2561ec4a1e48c87083d1c7ecb4502f204bb4391300";

/**
 * The database CLI 2.109.1's stack runs (config.toml major_version 17), for
 * the throwaway database `types:gen` builds when given no URL.
 */
export const POSTGRES_IMAGE =
  "public.ecr.aws/supabase/postgres:17.6.1.143@sha256:80d7b27c3e8d77cfa7226eee9508671796da214781ff15a35b3670d7ad5ee453";

/**
 * The registries Supabase publishes these images to, in the order to try. The
 * second is the one the Supabase CLI itself falls back to when the first
 * refuses (`supabase start` does this on its own; this file's two images are
 * pulled by `docker run`, which does not).
 *
 * Why there is a second at all: on 2026-12-27 public.ecr.aws answered CI's
 * anonymous pulls with "Data limit exceeded". The CLI's stack came up from
 * ghcr.io, and then `types:check` died asking the first registry for
 * postgres-meta, which turned `verify` red on main for a change that touched
 * no database code.
 *
 * Safe because both images are pinned BY DIGEST: a digest names the bytes, so
 * the same reference on another registry is the same image or no image at
 * all. Read 2026-12-27: ghcr.io serves both digests, under the same tags.
 */
export const IMAGE_REGISTRIES = ["public.ecr.aws", "ghcr.io"] as const;

/** `image` on each registry, first choice first. Refuses a reference with no digest: only a digest makes a mirror safe. */
export function imageMirrors(image: string): string[] {
  const slash = image.indexOf("/");
  const registry = image.slice(0, slash);
  if (slash < 0 || !(IMAGE_REGISTRIES as readonly string[]).includes(registry)) {
    throw new Error(`types: ${image} is not on a registry this file knows (${IMAGE_REGISTRIES.join(", ")})`);
  }
  if (!/@sha256:[0-9a-f]{64}$/.test(image)) {
    throw new Error(`types: ${image} is not pinned by digest, so it cannot be pulled from a second registry`);
  }
  const rest = image.slice(slash);
  return [image, ...IMAGE_REGISTRIES.filter((r) => r !== registry).map((r) => `${r}${rest}`)];
}

export type ImageIo = {
  /** Is this exact reference already on the machine? */
  present: (ref: string) => boolean;
  /** Pull it. null when it worked, else what docker said. */
  pull: (ref: string) => string | null;
};

/**
 * The reference to run `image` by: a copy already on the machine if there is
 * one (from any registry, since the digest makes them the same image), else
 * the first registry that will serve it. `note` is a line for the log when
 * the first choice was not what served it, so a run that fell back says so.
 * When every registry refuses, the error names each and what it answered,
 * redacted.
 */
export function pickImage(image: string, io: ImageIo): { ref: string; note: string | null } {
  const refs = imageMirrors(image);
  const host = (ref: string) => ref.slice(0, ref.indexOf("/"));
  const local = refs.find((ref) => io.present(ref));
  if (local) return { ref: local, note: null };
  const refusals: string[] = [];
  for (const ref of refs) {
    const failure = io.pull(ref);
    if (failure === null) {
      return {
        ref,
        note: refusals.length === 0 ? null : `types: pulled the same image (same digest) from ${host(ref)}, after ${refusals.join("; ")}`,
      };
    }
    const said = redactSecrets(failure).trim().split("\n").filter(Boolean).at(-1) ?? "(nothing)";
    refusals.push(`${host(ref)} refused: ${said.slice(-300)}`);
  }
  throw new Error(`types: no registry would serve ${refs[0]}. ${refusals.join("; ")}. Is Docker running, and is the network up?`);
}

/**
 * The two schemas the migrations build. Not the CLI's default (`public` plus
 * config.toml's api.schemas, i.e. graphql_public): graphql_public belongs to
 * the platform, not to this repo, and nothing here calls it. `app` holds the
 * RLS helpers and is not exposed through the Data API: its types document
 * the SQL, no client can reach them.
 */
export const INCLUDED_SCHEMAS = "public,app";

/** Where the types live, from the repository root. */
export const TYPES_FILE = "packages/db/src/database.types.ts";

/** The one command that regenerates them. */
export const REGENERATE = "pnpm --filter @bis/db types:gen";

export type DockerRun = {
  /** `docker` arguments. Every PG_META_* value travels in `env`, by name only here. */
  args: string[];
  env: Record<string, string>;
};

/**
 * Where the generator's container finds the database: a named docker network
 * (the throwaway database's), or the machine's own. On Linux the container
 * shares the host's network; Docker Desktop (Windows, macOS) cannot, so a
 * loopback host there becomes host.docker.internal.
 */
export type Reach = { network: string } | { platform: NodeJS.Platform };

/**
 * `resolveImage`: turns the pinned reference into the one to run it by
 * (./run.ts passes pickImage, which may pull). It is CALLED HERE, after the
 * production refusal below, never by the caller beforehand: asked first, a
 * production URL pulled an image and only then was refused, and with docker
 * missing the refusal was never reached at all.
 */
export function pgMetaRun(
  dbUrl: string, reach: Reach, resolveImage: (pinned: string) => string = (pinned) => pinned,
): DockerRun {
  if (mentionsProduction(dbUrl)) {
    throw new Error(
      `types: refusing production's database (${PRODUCTION_SUPABASE_REF}). Generate from the migrations instead: ${REGENERATE}`,
    );
  }
  let url = dbUrl;
  const network: string[] = [];
  if ("network" in reach) {
    network.push("--network", reach.network);
  } else if (reach.platform === "linux") {
    network.push("--network", "host");
  } else {
    url = dbUrl.replace(/@(127\.0\.0\.1|localhost)([:/]|$)/, "@host.docker.internal$2");
  }
  const image = resolveImage(PG_META_IMAGE);
  const env = {
    PG_META_DB_URL: url,
    PG_META_GENERATE_TYPES: "typescript",
    PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS: INCLUDED_SCHEMAS,
    PG_META_GENERATE_TYPES_DETECT_ONE_TO_ONE_RELATIONSHIPS: "true",
  };
  return {
    args: ["run", "--rm", ...network, ...Object.keys(env).flatMap((name) => ["-e", name]), image, "node", "dist/server/server.js"],
    env,
  };
}

/**
 * Text from docker or postgres-meta with every credential hidden: the
 * user-info of any URL (`scheme://user:pass@` becomes `scheme://***@`, up to
 * the LAST `@` of the token, since a password that breaks the URL is exactly
 * the case postgres-meta echoes it whole) and any `password=` value. Applied
 * to the WHOLE text before it is shortened, so a cut can never split a URL
 * from its scheme and let the password through.
 */
export function redactSecrets(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s'"`]*@/gi, "$1***@")
    .replace(/(password=)[^\s&'"`]*/gi, "$1***");
}

/**
 * The generator's stdout, if it is a types file. postgres-meta prints its
 * errors to the same stream, so an unreachable database must never become
 * the checked-in file. What it printed instead is quoted redacted.
 */
export function acceptGenerated(stdout: string): string {
  if (!stdout.startsWith("export type Json =") || !stdout.includes("\nexport type Database = {")) {
    throw new Error(`types: postgres-meta did not print a types file. It printed: ${redactSecrets(stdout).slice(-1500) || "(nothing)"}`);
  }
  return stdout;
}

/** null when `checkedIn` is byte for byte `generated`; otherwise what to tell the author. */
export function driftReport(checkedIn: string, generated: string): string | null {
  if (checkedIn === generated) return null;
  const a = checkedIn.split("\n");
  const b = generated.split("\n");
  let line = 0;
  while (line < a.length && line < b.length && a[line] === b[line]) line++;
  const quote = (s: string | undefined) => (s === undefined ? "(end of file)" : `\`${s}\``);
  return (
    `${TYPES_FILE} is not what the migrations generate (first difference at line ${line + 1}; ` +
    `checked in: ${quote(a[line])}, generated:  ${quote(b[line])}). ` +
    `Run \`${REGENERATE}\` (Docker must be running) and commit the result.`
  );
}

export type Verdict = { exitCode: 0 | 1; message: string };

/**
 * The check mode's whole decision, given the checked-in file's text and the
 * text just generated: exit 0 when they are byte for byte equal, else exit 1
 * with driftReport's message (an `::error::` annotation on a runner).
 */
export function checkVerdict(checkedIn: string, generated: string, onRunner: boolean): Verdict {
  const drift = driftReport(checkedIn, generated);
  if (drift === null) return { exitCode: 0, message: `types: ${TYPES_FILE} matches the schema` };
  return { exitCode: 1, message: `${onRunner ? "::error::" : ""}${drift}` };
}

export type Args = { mode: "write" | "check"; dbUrl: string | null };

const USAGE = "usage: run.ts write|check [--db-url-env <NAME of a variable holding a postgres URL>]";

/**
 * `--db-url-env NAME`, never the URL itself: pnpm prints a failed script's
 * whole command line, and a URL carries a password.
 */
export function parseArgs(argv: string[], env: Record<string, string | undefined>): Args {
  const [mode, ...rest] = argv;
  if (mode !== "write" && mode !== "check") throw new Error(USAGE);
  if (rest.length === 0) return { mode, dbUrl: null };
  if (rest.length !== 2 || rest[0] !== "--db-url-env" || !rest[1]) throw new Error(USAGE);
  const dbUrl = env[rest[1]];
  if (!dbUrl) throw new Error(`types: ${rest[1]} is empty or unset, so there is no database to generate from.`);
  return { mode, dbUrl };
}

/**
 * The SQL that builds the throwaway database, relative to packages/db, in the
 * CI stack's order (.github/scripts/ci-local-supabase.sh): the bootstrap,
 * then every migration by file name, as `supabase db push` applies them.
 */
export function schemaFiles(migrationDir: string[]): string[] {
  return [
    "supabase/bootstrap/ci-project.sql",
    ...migrationDir.filter((f) => f.endsWith(".sql")).sort().map((f) => `supabase/migrations/${f}`),
  ];
}
