// Runs the common checks of PostgreSQL again, compiled to a native executable. They are not in
// `test/connection-native.int.test.ts`, which runs its files one after the other and decides how long
// all the integration tests take.
// Not run natively: it is what compiles the others.
import { passNatively } from "../../helpers/native-tests.ts"

passNatively("test/engines/postgresql/**/*.int.test.ts")
