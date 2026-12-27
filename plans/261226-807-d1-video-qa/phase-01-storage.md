# Store and recover analyses

Apply the additive schema in `worker/migrations` to the new empty database after taking a recovery bookmark. Keep the account library's existing backup rows intact. Queue existing and restored analyses, replacements and purges in the same transaction as their local recovery data. Check isolation, replacement, pagination and replay after interruption using local D1. Keep user media in the configured bucket.
