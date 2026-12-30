/** What every type read from the catalog has. */
interface NamedType {
  readonly oid: number
  /** As shown to the user. */
  readonly name: string
  /** The OID of its array type (`typarray`), or 0 when there is none. */
  readonly arrayOid: number
}

/** An enum type and its labels. */
export interface EnumDefinition extends NamedType {
  readonly kind: "enum"
  /** In the order that sorts them. */
  readonly labels: readonly string[]
}

/** A domain. Its base type may be another domain, and may be defined later. */
export interface DomainDefinition extends NamedType {
  readonly kind: "domain"
  readonly baseOid: number
}

/** Any other type, such as a composite or a range. Its values stay text, checked by the server. */
export interface OtherDefinition extends NamedType {
  readonly kind: "other"
  /** What separates the elements of its arrays (`typdelim`), a comma by default. */
  readonly delimiter?: string
}

/** A type of one database, as the codecs need it. */
export type TypeDefinition = EnumDefinition | DomainDefinition | OtherDefinition
