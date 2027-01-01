// The tests that read recorded plans of MySQL and MariaDB again, compiled to native executables. They need
// no server, so they run with the unit tests, on every system.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("src/engines/{mysql/explain-tree,mariadb/explain-json}.test.ts")
