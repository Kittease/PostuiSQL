// Proves, without a server, that the login to MySQL and MariaDB is the same once compiled. CI runs it
// on the three systems; native.int.test.ts logs in to real servers.
import { compareNatively } from "../../helpers/native-programs.ts"

compareNatively("mysql-client")
