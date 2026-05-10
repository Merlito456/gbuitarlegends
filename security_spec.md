# Security Spec for YouTube Melodic Solos

## Data Invariants
- A song must have a valid YouTube ID and three chart levels.
- Only authenticated admins can write/delete songs (though for this simple request, we'll implement public read and protected write).

## The Dirty Dozen Payloads
1. Create song as unauthenticated user. (Denied)
2. Create song with missing charts. (Denied)
3. Create song with extremely large chart string (size protection). (Denied)
4. Update song title as non-admin. (Denied)
5. Inject script into song artist field. (Denied)
6. Delete song as non-admin. (Denied)
7. Create song with invalid YouTube ID format. (Denied)
8. Create song with empty title. (Denied)
9. Bulk delete songs. (Denied)
10. Read list without filters (if we had private data, but songs are public). (Allowed for read)
11. Update createdAt timestamp (Immutable). (Denied)
12. Create song with future timestamp. (Denied)

## Rules Draft Strategy
- Provide global read to `songs`.
- Restrict write to authenticated admins (since the user requested a password, I will use a simple check but recommend real Auth for production).
- Verify data structure in `isValidSong`.
