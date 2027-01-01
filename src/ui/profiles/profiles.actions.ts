// The keys that change the saved profiles, in their panel and in their form.
import { otherEngines } from "../../engines/index.ts"
import { checkForm } from "../components/dialog.ts"
import type { Action, Mode } from "../keymap/keymap.ts"
import type { App } from "../panel.ts"
import {
  createOtherProfile,
  createProfile,
  deleteProfile,
  describeOtherProfile,
  duplicateProfile,
  editProfile,
} from "./manage.ts"
import { profileFormComponent } from "./profile-form.ts"
import { currentProfile, currentTemporary } from "./saved.ts"

/** Also while typing in a field. */
const always: readonly Mode[] = ["normal", "insert"]

// After the key that disconnects, which matters more when there is no room for every hint.
export const order = 110

/** It has no hint: the line of hints stays the one of PostgreSQL. The help has it. */
function otherProfileAction(app: App): Action {
  return {
    id: "profiles.new-other",
    description: describeOtherProfile(),
    bindings: [{ context: "panel:profiles", keys: "N" }],
    run: () => app.run(() => createOtherProfile(app)),
  }
}

/** The actions on the profile under the cursor, and the one of the form. */
export function profilesActions(app: App): readonly Action[] {
  const hasProfile = () => currentProfile(app.state) !== null
  return [
    {
      id: "profiles.new",
      description: "create a profile",
      hint: { label: "new" },
      bindings: [{ context: "panel:profiles", keys: "n" }],
      run: () => app.run(() => createProfile(app)),
    },
    ...(otherEngines().length === 0 ? [] : [otherProfileAction(app)]),
    {
      id: "profiles.edit",
      description: "edit the profile",
      hint: { label: "edit", when: hasProfile },
      bindings: [{ context: "panel:profiles", keys: "e" }],
      run: () => app.run(() => editProfile(app)),
    },
    {
      id: "profiles.duplicate",
      description: "duplicate the profile",
      hint: {
        label: "duplicate",
        when: () => hasProfile() || currentTemporary(app.state) !== null,
      },
      bindings: [{ context: "panel:profiles", keys: "y" }],
      run: () => app.run(() => duplicateProfile(app)),
    },
    {
      id: "profiles.delete",
      description: "delete the profile",
      hint: { label: "delete", when: hasProfile },
      bindings: [{ context: "panel:profiles", keys: "dd" }],
      run: () => app.run(() => deleteProfile(app)),
    },
    {
      id: "profiles.test-connection",
      description: "try to connect with the values of the form",
      hint: { label: "test connection" },
      bindings: [{ context: `component:${profileFormComponent}`, keys: "ctrl+t", modes: always }],
      run: () => app.run(() => checkForm(app)),
    },
  ]
}
