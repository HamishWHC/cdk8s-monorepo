import { Chart } from "cdk8s";
import { Construct } from "constructs";
import { getDefaultNamespaceName } from "../charts/system/namespaces";
import { PocketIdUserGroup } from "../imports/pocketid.internal";

export interface IdPGroupProps {
	/** The group's name in Pocket ID, and in the groups claim. Group names are global, so prefix app groups. */
	name: string;
	displayName?: string;
	/** Groups whose members this group's clients also admit, e.g. `family` for `extended-family`. */
	inherits?: IdPGroup[];
}

/**
 * A Pocket ID user group. Its members are managed in Pocket ID's admin UI, never here.
 *
 * Pocket ID has no nested groups, so inheritance happens in the clients: an `OIDCClient` allowing this group also
 * allows every group it inherits from.
 */
export class IdPGroup extends Construct {
	readonly name: string;
	readonly namespace: string;
	readonly inherits: readonly IdPGroup[];
	group: PocketIdUserGroup;

	constructor(scope: Construct, id: string, props: IdPGroupProps) {
		super(scope, id);
		this.name = props.name;
		this.namespace = Chart.of(this).namespace ?? getDefaultNamespaceName(this) ?? "default";
		this.inherits = props.inherits ?? [];

		this.group = new PocketIdUserGroup(this, "default", {
			metadata: { name: props.name },
			// Leaving `users` unset leaves membership to the UI; setting it would replace the UI's.
			spec: { name: props.name, friendlyName: props.displayName },
		});
	}

	/** This group and every group it inherits from, transitively. */
	get expanded(): IdPGroup[] {
		const groups = new Set<IdPGroup>();
		const visit = (group: IdPGroup) => {
			if (groups.has(group)) return;
			groups.add(group);
			group.inherits.forEach(visit);
		};
		visit(this);
		return [...groups];
	}

	/** The groups-claim values that count as this group, for apps that map roles from the claim. */
	get groupNames(): string[] {
		return this.expanded.map((group) => group.name);
	}
}
