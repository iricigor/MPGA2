/** Which build this is. It is fixed when the files are built, so it also holds for cached and restored copies. */
export interface BuildIdentity {
  readonly version: string;
  /** "development" means that the files were not built by the deployment workflow. */
  readonly environment: "production" | "preview" | "development";
  readonly builtAt: string;
  readonly commit?: string;
  readonly run?: string;
  readonly runUrl?: string;
  readonly pullRequest?: string;
}

/** Reads what the deployment workflow says about the build. A deployment that cannot be traced must not be built. */
export function buildIdentity(env: Readonly<Record<string, string | undefined>>, version: string, now: Date): BuildIdentity {
  const environment = env.GALLEB_BUILD_ENVIRONMENT;
  const builtAt = now.toISOString();
  if (!environment) return { version, environment: "development", builtAt };
  if (environment !== "production" && environment !== "preview") {
    throw new Error("GALLEB_BUILD_ENVIRONMENT must be production or preview.");
  }
  const { GALLEB_BUILD_COMMIT: commit = "", GALLEB_BUILD_RUN: run = "", GALLEB_BUILD_RUN_URL: runUrl = "",
    GALLEB_BUILD_PULL_REQUEST: pullRequest = "" } = env;
  if (!/^[0-9a-f]{40}$/.test(commit) || !/^\d+$/.test(run)) {
    throw new Error("A deployed build needs GALLEB_BUILD_COMMIT and GALLEB_BUILD_RUN.");
  }
  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/.test(runUrl)) {
    throw new Error("A deployed build needs GALLEB_BUILD_RUN_URL.");
  }
  return { version, environment, builtAt, commit, run, runUrl, ...(/^\d+$/.test(pullRequest) && { pullRequest }) };
}