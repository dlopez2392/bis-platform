import { describe, expect, it } from "vitest";
import {
  IMAGE_REGISTRIES,
  INCLUDED_SCHEMAS,
  PG_META_IMAGE,
  POSTGRES_IMAGE,
  REGENERATE,
  TYPES_FILE,
  acceptGenerated,
  checkVerdict,
  driftReport,
  parseArgs,
  imageMirrors,
  pgMetaRun,
  pickImage,
  redactSecrets,
  schemaFiles,
} from "./plan";

// The generator behind `types:gen` and CI's `types:check` (./run.ts). Both
// must produce the same bytes for the same schema, so both go through
// pgMetaRun: one image, one set of PG_META_* settings, whatever the platform.

const LOCAL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const GENERATED = "export type Json =\n  | string\n\nexport type Database = {\n  public: {}\n}\n";

// On 2026-12-27 public.ecr.aws refused CI's anonymous pulls ("Data limit
// exceeded"). The Supabase CLI fell back to ghcr.io by itself and the stack
// came up; `types:check` asked the first registry for postgres-meta by name,
// got the same refusal, and turned `verify` red on main for a change with no
// database code in it.
describe("pickImage: a pinned image from whichever registry will serve it", () => {
  const ECR_META = PG_META_IMAGE;
  const GHCR_META = PG_META_IMAGE.replace("public.ecr.aws/", "ghcr.io/");
  const LIMIT = "docker: Error response from daemon: error from registry: Data limit exceeded";
  /** A stand-in docker: which references are on the machine, and what each registry answers. */
  const io = (present: string[], answers: Record<string, string | null>) => {
    const pulled: string[] = [];
    return {
      pulled,
      present: (ref: string) => present.includes(ref),
      pull: (ref: string) => { pulled.push(ref); return ref in answers ? answers[ref]! : "no such registry in this test"; },
    };
  };

  it("names the same image on every registry: the same path, tag and DIGEST, its own registry first", () => {
    expect(IMAGE_REGISTRIES).toEqual(["public.ecr.aws", "ghcr.io"]);
    expect(imageMirrors(ECR_META)).toEqual([ECR_META, GHCR_META]);
    expect(imageMirrors(POSTGRES_IMAGE)[1]).toBe(POSTGRES_IMAGE.replace("public.ecr.aws/", "ghcr.io/"));
    // Whatever the registry, the bytes asked for are the pinned ones.
    for (const ref of imageMirrors(ECR_META)) expect(ref.split("@")[1]).toBe(PG_META_IMAGE.split("@")[1]);
  });

  // MUTATION: drop the digest test in imageMirrors and a tag-only reference is
  // mirrored — this FAILS. A tag on a second registry is whatever was pushed there.
  it("refuses to mirror a reference with no digest, or one on a registry it does not know", () => {
    expect(() => imageMirrors("public.ecr.aws/supabase/postgres-meta:v0.96.6")).toThrow(/not pinned by digest/);
    expect(() => imageMirrors(PG_META_IMAGE.replace("public.ecr.aws/", "registry.example/"))).toThrow(/not on a registry this file knows/);
    expect(() => imageMirrors("postgres-meta")).toThrow(/not on a registry this file knows/);
  });

  it("the ordinary day: pulls from the image's own registry, asks no other, and has nothing to announce", () => {
    const d = io([], { [ECR_META]: null });
    expect(pickImage(ECR_META, d)).toEqual({ ref: ECR_META, note: null });
    expect(d.pulled).toEqual([ECR_META]);
  });

  // MUTATION: return after the first refusal instead of trying the next
  // registry — this FAILS, and it is the failure that reddened main.
  it("the first registry refuses: pulls the same digest from the second, runs it by THAT name, and says so", () => {
    const d = io([], { [ECR_META]: LIMIT, [GHCR_META]: null });
    const picked = pickImage(ECR_META, d);
    expect(picked.ref).toBe(GHCR_META);
    expect(d.pulled).toEqual([ECR_META, GHCR_META]);
    expect(picked.note).toContain("ghcr.io");
    expect(picked.note).toContain("public.ecr.aws refused");
    expect(picked.note).toContain("Data limit exceeded");
  });

  it("a copy already on the machine is used as it is, from either registry, with no pull at all", () => {
    const own = io([ECR_META], {});
    expect(pickImage(ECR_META, own)).toEqual({ ref: ECR_META, note: null });
    expect(own.pulled).toEqual([]);
    // The CLI's own fallback may have left the ghcr.io copy behind: same digest, same image.
    const mirror = io([GHCR_META], {});
    expect(pickImage(ECR_META, mirror)).toEqual({ ref: GHCR_META, note: null });
    expect(mirror.pulled).toEqual([]);
  });

  it("every registry refuses: fails naming each one and what it answered, never a password", () => {
    const d = io([], {
      [ECR_META]: LIMIT,
      [GHCR_META]: "progress line\nError: denied for https://robot:hunter2@ghcr.io/v2/ password=hunter2",
    });
    let message = "";
    try { pickImage(ECR_META, d); } catch (e) { message = (e as Error).message; }
    expect(message).toContain("no registry would serve");
    expect(message).toContain("public.ecr.aws refused: docker: Error response from daemon: error from registry: Data limit exceeded");
    expect(message).toContain("ghcr.io refused: Error: denied");
    expect(message).not.toContain("hunter2");
    expect(message).not.toContain("progress line");
  });
});

describe("pgMetaRun: the one way the types are generated", () => {
  it("runs the pinned postgres-meta image's own generator with the CLI's settings, for public and app only", () => {
    const run = pgMetaRun(LOCAL, { platform: "linux" });
    expect(run.args.at(-3)).toBe(PG_META_IMAGE);
    expect(run.args.slice(-2)).toEqual(["node", "dist/server/server.js"]);
    expect(run.env).toMatchObject({
      PG_META_GENERATE_TYPES: "typescript",
      PG_META_GENERATE_TYPES_INCLUDED_SCHEMAS: "public,app",
      PG_META_GENERATE_TYPES_DETECT_ONE_TO_ONE_RELATIONSHIPS: "true",
    });
    expect(INCLUDED_SCHEMAS).toBe("public,app");
  });

  it("pins the image by digest, so a re-pushed tag cannot change the output on one machine and not another", () => {
    expect(PG_META_IMAGE).toMatch(/^public\.ecr\.aws\/supabase\/postgres-meta:v0\.96\.6@sha256:[0-9a-f]{64}$/);
  });

  it("runs the generator by whatever reference its resolver chose for the PINNED image, and by the pinned one when given none", () => {
    const mirror = PG_META_IMAGE.replace("public.ecr.aws/", "ghcr.io/");
    const asked: string[] = [];
    const run = pgMetaRun(LOCAL, { platform: "linux" }, (pinned) => { asked.push(pinned); return mirror; });
    expect(asked).toEqual([PG_META_IMAGE]);
    expect(run.args.at(-3)).toBe(mirror);
    expect(pgMetaRun(LOCAL, { platform: "linux" }).args.at(-3)).toBe(PG_META_IMAGE);
  });

  // PR 434 review: the resolver may PULL. Called by the caller first (as an
  // argument), a production URL downloaded an image and was only then refused,
  // and with docker missing the refusal was never reached. MUTATION: move the
  // resolveImage call above the production check in pgMetaRun — this FAILS.
  it("refuses production before it asks for any image", () => {
    const asked: string[] = [];
    const production = "postgresql://postgres:pw@db.tlbkbmlrfafquucsmsmm.supabase.co:5432/postgres";
    expect(() => pgMetaRun(production, { platform: "linux" }, (pinned) => { asked.push(pinned); return pinned; }))
      .toThrow(/refusing production/);
    expect(asked).toEqual([]);
  });

  it("hands the DB URL to docker through the environment, never on its command line (a URL carries a password)", () => {
    const run = pgMetaRun(LOCAL, { platform: "linux" });
    expect(run.env.PG_META_DB_URL).toBe(LOCAL);
    expect(run.args.filter((a) => a.includes("postgresql://"))).toEqual([]);
    for (const name of Object.keys(run.env)) expect(run.args).toContain(name);
  });

  it("on Linux (CI) reaches the runner's stack through the host network, URL untouched", () => {
    const run = pgMetaRun(LOCAL, { platform: "linux" });
    expect(run.args.slice(0, 4)).toEqual(["run", "--rm", "--network", "host"]);
    expect(run.env.PG_META_DB_URL).toBe(LOCAL);
  });

  it.each(["127.0.0.1", "localhost"])("on Docker Desktop (Windows, macOS) points %s at the host instead, since the container's loopback is its own", (host) => {
    const run = pgMetaRun(`postgresql://postgres:pw@${host}:55461/pre`, { platform: "win32" });
    expect(run.args).not.toContain("--network");
    expect(run.env.PG_META_DB_URL).toBe("postgresql://postgres:pw@host.docker.internal:55461/pre");
  });

  it("joins a named docker network unchanged (the throwaway database's own)", () => {
    const url = "postgresql://postgres:postgres@bis-types-db:5432/postgres";
    const run = pgMetaRun(url, { network: "bis-types-net" });
    expect(run.args.slice(0, 4)).toEqual(["run", "--rm", "--network", "bis-types-net"]);
    expect(run.env.PG_META_DB_URL).toBe(url);
  });

  it("refuses production's database, naming the ref and not the URL", () => {
    const prod = "postgresql://postgres.tlbkbmlrfafquucsmsmm:s3cret@aws-0-us-east-1.pooler.supabase.com:5432/postgres";
    expect(() => pgMetaRun(prod, { platform: "linux" })).toThrow(/production/);
    expect(() => pgMetaRun(prod, { platform: "linux" })).not.toThrow(/s3cret/);
  });
});

describe("acceptGenerated: what the generator printed is a types file, or nothing is written", () => {
  it("passes a types file through byte for byte", () => {
    expect(acceptGenerated(GENERATED)).toBe(GENERATED);
  });

  it.each([
    ["nothing", ""],
    ["an error", "Error: connect ECONNREFUSED 127.0.0.1:54322\n"],
    ["a file with no Database type", "export type Json = string\n"],
  ])("refuses %s", (_label, out) => {
    expect(() => acceptGenerated(out)).toThrow(/did not print a types file/);
  });
});

describe("driftReport: the CI check's verdict", () => {
  it("is null when the checked-in file is exactly what the schema generates", () => {
    expect(driftReport(GENERATED, GENERATED)).toBeNull();
  });

  it("names the file, the first line that differs, and the command that fixes it", () => {
    const stale = GENERATED.replace("public: {}", "public: { old: true }");
    const report = driftReport(stale, GENERATED);
    expect(report).toContain(TYPES_FILE);
    expect(report).toContain("line 5");
    expect(report).toContain(REGENERATE);
    expect(REGENERATE).toBe("pnpm --filter @bis/db types:gen");
  });

  it("quotes the differing line from both sides, so a CI log alone says what changed", () => {
    const stale = GENERATED.replace("public: {}", "public: { old: true }");
    const report = driftReport(stale, GENERATED);
    expect(report).toContain("checked in: `  public: { old: true }`");
    expect(report).toContain("generated:  `  public: {}`");
  });

  it("counts a missing trailing newline or a CRLF file as drift (the comparison is bytes)", () => {
    expect(driftReport(GENERATED.trimEnd(), GENERATED)).not.toBeNull();
    expect(driftReport(GENERATED.replace(/\n/g, "\r\n"), GENERATED)).not.toBeNull();
  });
});

describe("checkVerdict: the check mode's whole decision", () => {
  it("passes (exit 0) when the checked-in file is exactly what the schema generates", () => {
    expect(checkVerdict(GENERATED, GENERATED, true)).toEqual({ exitCode: 0, message: `types: ${TYPES_FILE} matches the schema` });
  });

  it("fails (exit 1) on drift with an ::error:: line naming the file and `types:gen` on a runner", () => {
    const v = checkVerdict(GENERATED.replace("public: {}", "public: { old: true }"), GENERATED, true);
    expect(v.exitCode).toBe(1);
    expect(v.message.startsWith(`::error::${TYPES_FILE} is not what the migrations generate`)).toBe(true);
    expect(v.message).toContain("Run `pnpm --filter @bis/db types:gen`");
  });

  it("fails the same way off a runner, without the annotation prefix", () => {
    const v = checkVerdict("", GENERATED, false);
    expect(v.exitCode).toBe(1);
    expect(v.message.startsWith(`${TYPES_FILE} is not`)).toBe(true);
  });
});

describe("redactSecrets: nothing the generator or docker echoes prints a password", () => {
  // The review's probe: postgres-meta echoes a URL it cannot parse, whole.
  const PROBE = "postgresql://postgres:s3cr/et@w0rd%21@127.0.0.1:54322/postgres?sslmode=disable&password=hunter2";

  it("hides the user-info of every URL and every password= value, keeping the rest readable", () => {
    const out = redactSecrets(`Error: invalid connection string "${PROBE}"
at parse (x.js:1)`);
    for (const secret of ["s3cr", "et@w0rd", "%21", "hunter2"]) expect(out).not.toContain(secret);
    expect(out).toContain("postgresql://***@127.0.0.1:54322/postgres?sslmode=disable&password=***");
    expect(out).toContain("at parse (x.js:1)");
  });

  it("leaves text with no URL or password alone", () => {
    expect(redactSecrets("connect ECONNREFUSED 127.0.0.1:54322")).toBe("connect ECONNREFUSED 127.0.0.1:54322");
  });

  it("is applied to what acceptGenerated quotes, before it shortens it", () => {
    const echoed = "x".repeat(400) + ` failed for ${PROBE}`;
    expect(() => acceptGenerated(echoed)).toThrow(/did not print a types file/);
    expect(() => acceptGenerated(echoed)).not.toThrow(/s3cr|hunter2/);
    try { acceptGenerated(echoed); } catch (e) { expect((e as Error).message).toContain("***@127.0.0.1"); }
  });
});

describe("parseArgs: the URL comes from a variable NAMED on the command line, so no URL is ever in argv (pnpm echoes argv when a script fails)", () => {
  it("defaults to writing from a throwaway database", () => {
    expect(parseArgs(["write"], {})).toEqual({ mode: "write", dbUrl: null });
  });

  it("takes check and the name of the variable holding an existing database's URL", () => {
    expect(parseArgs(["check", "--db-url-env", "SUPABASE_DB_URL"], { SUPABASE_DB_URL: LOCAL })).toEqual({ mode: "check", dbUrl: LOCAL });
  });

  it("refuses a named variable that is empty or unset, naming the variable and nothing else", () => {
    expect(() => parseArgs(["check", "--db-url-env", "SUPABASE_DB_URL"], {})).toThrow("SUPABASE_DB_URL is empty or unset");
    expect(() => parseArgs(["check", "--db-url-env", "SUPABASE_DB_URL"], { SUPABASE_DB_URL: "" })).toThrow(/SUPABASE_DB_URL/);
  });

  it.each([[[]], [["generate"]], [["check", "--db-url-env"]], [["check", "--db-url", LOCAL]], [["write", "--schema", "x"]]])(
    "refuses %j",
    (argv) => {
      expect(() => parseArgs(argv, { SUPABASE_DB_URL: LOCAL })).toThrow(/usage/);
    },
  );
});

describe("schemaFiles: the throwaway database is built in the CI stack's order", () => {
  it("applies the bootstrap first, then every migration in file-name order, and nothing else", () => {
    const files = schemaFiles(["0002_b.sql", "README.md", "0010_c.sql", "0001_a.sql"]);
    expect(files).toEqual([
      "supabase/bootstrap/ci-project.sql",
      "supabase/migrations/0001_a.sql",
      "supabase/migrations/0002_b.sql",
      "supabase/migrations/0010_c.sql",
    ]);
  });

  // Since 2026-11-13 new migrations are timestamped (../migrations/names.ts)
  // and the numbered ones stay: the legacy files first, then the new ones by
  // time, the order `supabase db push` applies them in on the CI stacks.
  it("puts every legacy file before every timestamped one, and the timestamped ones in time order", () => {
    const files = schemaFiles(["20261114000000_b.sql", "0116_z.sql", "20261113235959_a.sql", "0001_a.sql"]);
    expect(files).toEqual([
      "supabase/bootstrap/ci-project.sql",
      "supabase/migrations/0001_a.sql",
      "supabase/migrations/0116_z.sql",
      "supabase/migrations/20261113235959_a.sql",
      "supabase/migrations/20261114000000_b.sql",
    ]);
  });
});
