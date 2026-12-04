"use client"

import { collection, getDocsFromServer, limit, query, where } from "firebase/firestore"
import { db } from "@/lib/firebase/firebase"
import { getClientById } from "@/lib/firebase/firestore"
import {
  ContactAssociationError,
  freshReinterventionContact,
  recoverLegacyReinterventionContactId,
  resolveTicketLocation,
  type SyncRecord,
} from "@/firebase-functions/src/client-ticket-sync"

import { ReinterventionEquipmentError, prepareRevisionReinterventionEquipment, validateRevisionReinterventionEquipment } from "./reintervention-equipment"

async function getReinterventionClient(work: SyncRecord) {
  const id = work.clientId || work.clientInfo?.id
  let client: SyncRecord | null = id ? await getClientById(String(id), { serverOnly: true }) : null
  if (!id) {
    const matches = await getDocsFromServer(query(collection(db, "clienti"), where("nume", "==", work.client || ""), limit(2)))
    if (matches.size === 1) client = { ...matches.docs[0].data(), id: matches.docs[0].id }
  }
  if (!client) throw new ContactAssociationError("Clientul nu poate fi identificat. Selectați clientul actual.")
  return client
}

export async function prepareReinterventionContact(work: SyncRecord) {
  let client: SyncRecord | undefined
  let location: SyncRecord | undefined
  try {
    client = await getReinterventionClient(work)
    location = resolveTicketLocation(client, work)
    const contactId = recoverLegacyReinterventionContactId(client, location, work)
    const contact = freshReinterventionContact(client, contactId ? { ...work, contactId } : work)
    return {
      ...contact,
      ...(work.tipLucrare === "Revizie" ? prepareRevisionReinterventionEquipment(client, work) : {}),
    }
  } catch (error) {
    if (!(error instanceof ContactAssociationError)) throw new Error("Datele clientului nu au putut fi citite. Reîncercați înainte de a crea reintervenția.")
    return {
      client: client?.nume || work.client || "",
      clientId: client?.id || work.clientId || work.clientInfo?.id || "",
      locatie: location?.id ? location.nume || "" : "",
      locationId: location?.id || "",
      contactId: "", persoanaContact: "", telefon: "", persoanaContactEmail: "",
      ...(work.tipLucrare === "Revizie" ? prepareRevisionReinterventionEquipment(client || {}, work) : {}),
      persoaneContact: location?.id ? location.persoaneContact || [] : [],
      contactSelectionRequired: true,
      contactSelectionMessage: error.message,
    }
  }
}

export async function refreshReinterventionContact(work: SyncRecord) {
  if (work.contactSelectionRequired) {
    if (!work.clientId) throw new ContactAssociationError("Selectați explicit clientul înainte de salvare.")
    if (!work.locationId) throw new ContactAssociationError("Selectați explicit locația înainte de salvare.")
    if (!work.contactId) throw new ContactAssociationError("Selectați explicit contactul actual înainte de salvare.")
  }
  let fresh: SyncRecord
  try {
    const client = await getReinterventionClient(work)
    fresh = freshReinterventionContact(client, work)
    if (Array.isArray(work.reinterventionEquipmentIds)) {
      Object.assign(fresh, validateRevisionReinterventionEquipment(client, work))
    }
  } catch (error) {
    if (error instanceof ContactAssociationError || error instanceof ReinterventionEquipmentError) throw error
    throw new Error("Datele actuale ale clientului nu au putut fi citite. Reintervenția nu a fost creată. Reîncercați.")
  }
  const oldValues = work.contactSync?.values || {}
  for (const field of ["persoanaContact", "telefon", "persoanaContactEmail"]) {
    // A change made deliberately in this new form survives the second server read.
    if (Object.prototype.hasOwnProperty.call(oldValues, field) && work[field] !== oldValues[field]) {
      fresh[field] = work[field]
      fresh.contactSync.conflicts.push(field)
    }
  }
  return fresh
}
