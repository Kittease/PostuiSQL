// The catalog of the seed of MariaDB, compared with the same model as that of MySQL.
import { mariadbServer } from "../../../scripts/mysql.ts"
import { createCatalogService } from "../../../src/engines/mariadb/catalog.ts"
import { mariadbDialect } from "../../../src/engines/mariadb/dialect.ts"
import { checkCatalog } from "../mysql/catalog-checks.ts"

checkCatalog({
  server: mariadbServer,
  dialect: mariadbDialect,
  catalog: createCatalogService,
  // Its sequence, `invoice_numbers`, is not a table.
  ownTables: ["mariadb_samples"],
  ownIndexes: [],
  checkNames: ["customers: email", "order_items: quantity", "products: price"],
})
