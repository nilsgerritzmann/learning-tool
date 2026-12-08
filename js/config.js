// Supabase project for syncing between devices (web app only).
// The anon key is meant to be public: row-level security in the database lets
// each signed-in person read and write only their own rows.
export const CONFIG = {
  supabaseUrl: '',
  supabaseAnonKey: '',
};
