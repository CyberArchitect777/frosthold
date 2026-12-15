// The date of the commit this build was made from, stamped in by vite.config.js (__COMMIT_DATE__),
// so the owner can tell which version they're looking at. Builds outside Vite (the test scripts) say 'dev'.
/* global __COMMIT_DATE__ */
export const COMMIT_DATE = typeof __COMMIT_DATE__ !== 'undefined' ? __COMMIT_DATE__ : 'dev'
export const BUILD_LABEL = COMMIT_DATE === 'dev' ? 'DEV BUILD' : `COMMIT ${COMMIT_DATE}`
