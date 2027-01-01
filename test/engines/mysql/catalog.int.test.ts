// The catalog of the seed of MySQL.
import { mysqlServer } from "../../../scripts/mysql.ts"
import { createCatalogService } from "../../../src/engines/mysql/catalog.ts"
import { mysqlDialect } from "../../../src/engines/mysql/dialect.ts"
import { checkCatalog } from "./catalog-checks.ts"

checkCatalog({
  server: mysqlServer,
  dialect: mysqlDialect,
  catalog: createCatalogService,
  ownTables: [],
  ownIndexes: [
    "customers: CREATE INDEX customers_lower_name_idx ON shop.customers ((lower(`name`)))",
  ],
  checkNames: [
    "customers: customers_chk_1",
    "order_items: order_items_chk_1",
    "products: products_chk_1",
  ],
})
