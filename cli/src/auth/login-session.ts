/**
 * The person's `ph login` at the project's company Renown: the session the
 * Cli acts as the builder with (Vetra Labs, Renown's owner fields, the
 * Studio switchboard's operator fields). Not the agent's session: an agent
 * never registers an app or connects a drive. The login's own key and
 * credential sign (`openSession` with `place: "home"`, "the first session of
 * your login"); nothing here asks for a pseudonym or makes a key.
 */
import { readLogin, type LoginInfo } from "@powerhousedao/shared/clis/identity";
import { bearerAudienceOf } from "@renown/sdk/bearer-audience";
import { companyRenownOf } from "../labs/project-renown.js";

type Env = Readonly<Record<string, string | undefined>>;

/** The login at the company Renown: none, past its date, or signing. */
export type LoginState = "none" | "expired" | "ok";

/** What the Cli knows of the login, from its files only. */
export interface LoginStatus {
  state: LoginState;
  /** The project's company Renown; unset for a project without one. */
  renownUrl?: string;
  login?: LoginInfo;
}

/** The login at `workdir`'s company Renown, read from its files. */
export function loginStatus(workdir: string, env: Env = process.env, now = Date.now()): LoginStatus {
  const renownUrl = companyRenownOf(workdir);
  if (!renownUrl) return { state: "none" };
  const login = readLogin(env, now, { renownUrl });
  if (!login) return { state: "none", renownUrl };
  return { state: login.expired ? "expired" : "ok", renownUrl, login };
}

/** `none | expired | ok`: the login at `workdir`'s company Renown. */
export function loginState(workdir: string, env: Env = process.env, now = Date.now()): LoginState {
  return loginStatus(workdir, env, now).state;
}

/** What Studio asks for while there is no login to act with. */
export function signInHint(renownUrl: string | undefined): string {
  return renownUrl
    ? `Sign in with \`ph login --renown-url ${renownUrl}\` to connect.`
    : "This project names no company Renown: Vetra Labs is not used.";
}

/** No login at the company Renown signs: `ph login` there first. */
export class LoginRequiredError extends Error {
  constructor(
    readonly state: Exclude<LoginState, "ok">,
    readonly renownUrl: string | undefined,
  ) {
    super(
      state === "expired" && renownUrl
        ? `The login at ${renownUrl} has ended. ${signInHint(renownUrl)}`
        : signInHint(renownUrl),
    );
    this.name = "LoginRequiredError";
  }
}

/**
 * A bearer of the `ph login` session at `workdir`'s company Renown for the
 * host `aud` (a URL or `host[:port]`; it names the URL's authority, as
 * `bearerAudienceOf` spells it). Minted per call. Throws
 * {@link LoginRequiredError} when no login there signs.
 *
 * `PH_IDENTITY_KEY` is left out: it names a key a service signs with, never
 * the person, so it neither hides the login nor signs for it.
 */
export async function getLoginBearer(
  workdir: string,
  opts: { aud: string; expiresIn?: number; env?: Env },
): Promise<string> {
  const env = opts.env ?? process.env;
  const status = loginStatus(workdir, env);
  if (status.state !== "ok") throw new LoginRequiredError(status.state, status.renownUrl);
  const aud = bearerAudienceOf(opts.aud);
  if (!aud) throw new Error(`${opts.aud} names no host to bear for.`);
  const { openSession, LoginExpiredError, SessionApprovalRequiredError } = await import("@renown/sdk/identity");
  try {
    const session = await openSession({
      // `home` signs with the login's own key and its `ph` credential; the
      // label names nothing here. A `data-folder` session would issue a new
      // credential under it, which Renown's owner fields refuse.
      label: "vetra studio",
      place: "home",
      interactive: false,
      pseudonym: false,
      env: { ...env, PH_IDENTITY_KEY: undefined },
      projectDir: workdir,
      renownUrl: status.renownUrl,
    });
    return await session.bearer({ aud, expiresIn: opts.expiresIn ?? 600 });
  } catch (error) {
    if (error instanceof LoginExpiredError) throw new LoginRequiredError("expired", status.renownUrl);
    if (error instanceof SessionApprovalRequiredError) throw new LoginRequiredError("none", status.renownUrl);
    throw error;
  }
}
