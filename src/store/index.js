// Picks the data store: Supabase once its keys are in .env, otherwise a local JSON file.
import { useSupabase } from "../config.js";

export const store = useSupabase
  ? (await import("./supabaseStore.js")).supabaseStore
  : (await import("./fileStore.js")).fileStore;
