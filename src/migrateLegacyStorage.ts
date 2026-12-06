// doi fork: imported first by every window entry point, so settings saved
// under the old `monocode` key names are copied before any module reads them.
import { migrateLegacyStorageKeys } from "./shared/lib/legacyStorageKeys";

migrateLegacyStorageKeys();
