// Runs the integration tests of MariaDB again, compiled to native executables.
// Not run natively: it is what compiles the others.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("{src,test}/engines/mariadb/**/*.int.test.ts")
