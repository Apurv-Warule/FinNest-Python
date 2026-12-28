import { createAuthClient } from "@neon/auth";
import { BetterAuthReactAdapter } from "@neon/auth/react/adapters";

// This is the public Neon Auth endpoint for the existing FinNest account system.
const authUrl = "https://ep-fragrant-darkness-bsdpkj0x.neonauth.c-7.ap-southeast-1.aws.neon.tech/finnest/auth";

export const authClient = createAuthClient(authUrl, {
  adapter: BetterAuthReactAdapter(),
});
