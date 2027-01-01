// Runs the integration tests of MySQL again, compiled to native executables.
// Not run natively: it is what compiles the others.
import { shareLoginServers } from "../../helpers/login-servers.ts"
import { passNatively } from "../../helpers/native-tests.ts"

shareLoginServers()
passNatively("{src,test}/engines/mysql/**/*.int.test.ts")
