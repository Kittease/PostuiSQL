// Runs the integration tests of MySQL again, compiled to native executables.
// Not run natively: it is what compiles the others.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("{src,test}/engines/mysql/**/*.int.test.ts")
