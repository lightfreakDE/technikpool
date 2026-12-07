import type { AppErrorCode, ErrorParams } from './errors';

// The wording for every `AppErrorCode`, and the only copy of it. `.svelte.ts` is the
// extension wuchale extracts from, which is the whole reason this is a module of its own
// rather than a table inside `errors.ts`: a message written in a `.ts` file ships
// untranslated. Used from both sides — `appError` on the server, `getErrorMessage` on the
// client — so a failure reads in the user's language wherever it surfaces.
//
// The switch is exhaustive by construction: the `never` in the default branch fails
// `pnpm check` the moment a code is added without a message.

export function messageForErrorCode(code: AppErrorCode, params: ErrorParams = []): string {
	const p0 = String(params[0] ?? '');
	const p1 = String(params[1] ?? '');

	switch (code) {
		case 'device_code_invalid':
			return 'This code is not valid. Check it against the one the device shows.';
		case 'device_code_expired':
			return 'This code has expired. Start pairing on the device again for a new one.';
		case 'device_code_used':
			return 'This code has already been used. Start pairing on the device again for a new one.';
		case 'record_not_found':
			return 'This does not exist (any more).';
		// Authentication and permissions
		case 'unauthorized':
			return 'You are not allowed to do that.';
		case 'admin_required':
			return 'This needs system admin rights.';
		case 'not_org_member':
			return 'You are not a member of this organization.';
		case 'org_manage_forbidden':
			return 'Only org owners or system admins can manage this organization.';
		case 'billing_manage_forbidden':
			return 'Only org admins and owners can manage offers and invoices.';
		case 'billing_not_lender':
			return 'This organization has no equipment on that production to bill for.';
		case 'customer_required':
			return 'Please select or create a customer.';
		case 'production_delete_forbidden':
			return 'Only org admins and owners can delete productions.';
		case 'production_cancel_forbidden':
			return 'Only org admins and owners can cancel or reopen productions.';
		case 'asset_create_forbidden':
			return 'You are not allowed to create assets in this organization.';
		case 'approval_forbidden':
			return 'You are not allowed to approve assets from this organization.';
		case 'decline_forbidden':
			return 'You are not allowed to decline assets from this organization.';
		case 'product_edit_forbidden':
			return 'You need admin rights in one of your organizations to edit products.';
		case 'product_document_forbidden':
			return 'Only whoever added this PDF, or whoever may change the product, can change or remove it.';
		case 'product_document_invalid':
			return 'That upload is not a PDF this product can use. Try uploading it again.';
		case 'product_delete_forbidden':
			return 'You need admin rights in one of your organizations to delete products.';
		case 'product_merge_forbidden':
			return 'You need admin rights in one of your organizations to merge products.';
		case 'product_units_other_orgs':
			return `Units of this product belong to ${p0}. Only an admin there can change it.`;
		case 'product_merge_units_other_orgs':
			return `Units of "${p0}" belong to ${p1}. Only an admin there can merge it.`;
		case 'product_unowned_not_creator':
			return `No organization holds units of "${p0}", so only whoever added it or a system admin can change it.`;
		case 'connector_edit_forbidden':
			return 'You need admin rights in one of your organizations to edit connectors.';
		case 'rates_forbidden':
			return 'Only admins of this organization can set its prices.';

		// Invitations
		case 'invite_user_exists':
			return `${p0} already has an account. Add them from the organization's page.`;
		case 'invitation_not_found':
			return 'This invitation no longer exists.';

		// Catalogue: manufacturers, categories, products, connectors
		case 'catalog_revert_unavailable':
			return 'This change cannot be reverted because the product no longer exists.';
		case 'catalog_revert_stale':
			return 'Nothing left to revert: every field of this change has been edited again since.';
		case 'manufacturer_name_required':
			return 'A manufacturer needs a name.';
		case 'manufacturer_exists':
			return 'A manufacturer with this name already exists. Merge them instead.';
		case 'manufacturer_merge_product_clash':
			return `Both manufacturers have a product called ${p0}. Merge those products first.`;
		case 'manufacturer_merge_self':
			return 'A manufacturer cannot be merged into itself.';
		case 'category_name_required':
			return 'A category needs an English name.';
		case 'category_required':
			return 'A category is required for a new product.';
		case 'category_exists':
			return `Another category is already called "${p0}".`;
		case 'product_exists':
			return `This manufacturer already has a product called "${p0}".`;
		case 'product_required':
			return 'A product is required.';
		case 'product_has_units':
			return 'This product still has units. Merge it into the correct product instead.';
		case 'product_merge_self':
			return 'A product cannot be merged into itself.';
		case 'product_accessory_self':
			return 'A product cannot be an accessory of itself.';
		case 'product_no_units_in_org':
			return 'This organization has no units of that product.';
		case 'connector_exists':
			return `A connector called "${p0}" already exists.`;
		case 'connector_exists_different':
			return `A connector called "${p0}" already exists and is described differently. Give the new connector its own name, or ask a system admin to change the existing one.`;
		case 'connector_in_use':
			return `${p0} product(s) still use this connector. Rename it instead of deleting it.`;
		case 'connector_not_found':
			return 'One of these connectors is no longer in the catalog. Pick it again.';

		// Assets
		case 'asset_not_found':
			return `Tag "${p0}" not found.`;
		case 'asset_serial_ambiguous':
			return `Serial number "${p0}" is on more than one unit. Scan the asset tag instead.`;
		case 'assets_not_found':
			return 'No assets found.';
		case 'asset_tag_prefix_mismatch':
			return `Asset tag "${p0}" has to start with the org prefix "${p1}".`;
		case 'asset_tag_required':
			return 'Enter the asset tag, or tick "No asset tag".';
		case 'asset_tag_in_use':
			return `Asset tag "${p0}" is already on ${p1}.`;
		case 'asset_retired_status_only':
			return 'This unit is sold or decommissioned — only its status can be changed.';
		case 'asset_retired_no_accessories':
			return 'A sold or decommissioned unit cannot have accessories attached to it.';
		case 'asset_retired_no_attach':
			return 'A sold or decommissioned unit cannot be attached to anything.';
		case 'asset_retired_no_booking':
			return 'This unit is sold or decommissioned and can no longer be booked.';
		case 'asset_retired_no_bundle':
			return 'This unit is sold or decommissioned and cannot be added to a bundle.';
		case 'asset_retired_no_inspection':
			return 'This unit is sold or decommissioned and can no longer be inspected.';
		case 'inspection_date_invalid':
			return 'Enter the date the inspection took place.';
		case 'inspection_date_future':
			return 'An inspection cannot be recorded for a date that has not happened yet.';
		case 'inspection_not_found':
			return 'This inspection no longer exists.';
		case 'inspection_type_not_found':
			return 'This inspection type no longer exists.';
		case 'inspection_qualification_required':
			return `Only a member qualified for “${p0}” in this organization may record it. An inspection done by an outside firm can be entered as external.`;
		case 'inspection_external_details_required':
			return 'An external inspection needs the firm or inspector and their qualification.';
		case 'inspection_type_name_required':
			return 'Enter a name for the inspection type.';
		case 'inspection_type_exists':
			return `There is already an inspection type called “${p0}”.`;
		case 'inspection_fail_status_invalid':
			return 'A failed inspection can set a unit to broken, in maintenance, unavailable or decommissioned.';
		case 'qualification_date_invalid':
			return 'Enter the date the qualification runs until.';
		case 'member_not_found':
			return 'This member is no longer in the organization.';
		case 'defect_note_required':
			return 'Say what is wrong with the unit.';
		case 'asset_unavailable_no_booking':
			return 'This unit is marked unavailable and cannot be booked or checked out.';
		case 'asset_unavailable_no_bundle':
			return 'This unit is marked unavailable and cannot be added to a bundle.';
		case 'asset_wrong_organization':
			return 'That belongs to a different organization.';
		case 'asset_still_booked':
			return `This unit is still booked for "${p0}" — remove it there first.`;
		case 'assets_still_booked_one':
			return `One unit is still booked for ${p0} — remove it there first.`;
		case 'assets_still_booked_many':
			return `${p0} units are still booked (${p1}) — remove them there first.`;
		case 'asset_booking_conflict':
			return `This unit is already booked for "${p0}" during this time.`;
		case 'asset_delete_booked':
			return `This unit has been booked for "${p0}" — decommission it instead of deleting it.`;
		case 'asset_delete_history':
			return 'This unit has been scanned or checked out — decommission it instead of deleting it.';
		case 'asset_delete_inspected':
			return 'This unit has an inspection on record — decommission it instead of deleting it.';
		case 'asset_delete_has_accessories':
			return 'Other units are attached to this one as accessories — detach them first.';
		case 'asset_delete_billed':
			return 'This unit appears on an offer or invoice — decommission it instead of deleting it.';
		case 'asset_in_other_bundle':
			return `This unit is already in the bundle "${p0}" — remove it there first.`;
		case 'location_invalid':
			return 'Units of this organization can’t be put at that location.';
		case 'location_required':
			return 'A location is required.';
		case 'location_used_by_other_org':
			return 'Another organization has a unit at one of these locations; move it first.';
		// Every message here starts with a word, never with an interpolated value
		// or the quote around one: wuchale extracts a string in a function only
		// when it begins with an uppercase letter, so one opening on `"${p0}"`
		// compiles in, renders in English, and looks translated until someone
		// hits it.
		case 'cable_row_incomplete':
			return `The row "${p0}" says nothing about the cable — add ends, a length or a type.`;

		// Licences
		case 'license_not_a_license':
			return 'This unit is not a license, so it has no credentials.';
		case 'license_reveal_forbidden':
			return 'Credentials are only shown to whoever has this license checked out to their production, and to the organization that keeps it.';
		case 'license_edit_forbidden':
			return "Only org admins and owners can change a license's credentials.";
		case 'license_nothing_stored':
			return 'No credentials are stored for this license yet.';
		case 'license_credentials_empty':
			return 'Enter a license key, or a username and password.';

		// Accessories
		case 'accessory_self':
			return 'A unit cannot be its own accessory.';
		case 'accessory_nested':
			return 'That unit is itself an accessory — accessories are one level deep.';
		case 'accessory_org_mismatch':
			return 'An accessory has to belong to the same organization as what it is attached to.';
		case 'accessory_bundle_conflict':
			return 'An accessory is in whatever bundle its parent is in — pass one or the other.';
		case 'accessory_has_accessories':
			return 'That unit has accessories of its own — detach those first.';
		case 'accessory_already_attached':
			return 'That unit is already attached to another unit — detach it there first.';
		case 'accessory_in_bundle':
			return `That unit is in the bundle "${p0}" — remove it there first.`;
		case 'not_an_accessory':
			return 'That unit is not an accessory.';

		// Bundles
		case 'bundle_org_mismatch':
			return 'That bundle belongs to a different organization.';
		case 'bundle_tag_taken':
			return `Tag "${p0}" is already used by another bundle.`;
		case 'bundle_tag_on_unit':
			return `Tag "${p0}" is already on ${p1}. A bundle's sticker is scanned like a unit's, so the two must differ.`;
		case 'bundle_category_required':
			return 'A category is required for a new bundle type.';
		case 'bundle_type_required':
			return 'A bundle type is required.';
		case 'bundle_accessory_member':
			return 'This unit is an accessory — put the unit it is attached to in the bundle instead.';
		case 'bundle_accessory_remove':
			return 'This unit is an accessory and leaves the bundle with the unit it is attached to. Detach it first to take it out on its own.';
		case 'bundle_too_small':
			return 'A bundle needs at least two devices to be converted.';
		case 'bundle_main_not_member':
			return 'The selected main device is not in this bundle.';
		case 'bundle_main_is_accessory':
			return 'The main device cannot itself be an accessory.';
		case 'bundle_featured_not_member':
			return 'A main device has to be a product this bundle type actually contains.';
		case 'bundle_product_not_in_type':
			return 'This bundle type does not contain that product. Every case of a type holds the same gear.';
		case 'bundle_product_quantity_exceeded':
			return `This bundle type holds no more ${p0} than it already has.`;
		case 'bundle_nest_self':
			return 'A bundle cannot go inside itself.';
		case 'bundle_nest_outer_nested':
			return `This bundle sits inside "${p0}" itself, and bundles nest only one level deep.`;
		case 'bundle_nest_inner_has_kits':
			return `The bundle "${p0}" holds bundles of its own, and bundles nest only one level deep.`;
		case 'cable_color_length_invalid':
			return 'Each colour needs a length greater than zero.';
		case 'cable_color_length_duplicate':
			return `Two colours end at ${p0} m. Each length can have only one colour.`;
		case 'cable_color_invalid':
			return 'Pick a colour, or give your own colour a name and a value.';
		case 'bundle_convert_has_kits':
			return `This bundle holds other bundles (${p0}). Take them out first — a device cannot hold a bundle.`;
		case 'bundle_nest_org_mismatch':
			return 'A bundle can only go inside a bundle of the same organization.';
		case 'bundle_in_other_bundle':
			return `This bundle is already inside "${p0}" — take it out there first.`;
		case 'bundle_kit_not_in_type':
			return 'This bundle type does not hold a bundle of that type. Every case of a type holds the same gear.';
		case 'bundle_kit_quantity_exceeded':
			return `This bundle type holds no more "${p0}" than it already has.`;
		case 'bundle_composition_incomplete':
			return `A case of this bundle type is still short of ${p0}× ${p1}.`;
		case 'bundle_members_org_mismatch':
			return 'All units in a bundle must belong to the same organization.';
		case 'bundle_empty':
			return 'This bundle has no units.';
		case 'bundle_all_in_production':
			return 'All units of this bundle are already in this production.';
		case 'bundle_all_booked':
			return 'All units of this bundle are already booked during this production.';
		case 'bundle_copy_tag_single':
			return 'A tag names one case — leave it empty when copying a bundle more than once.';
		case 'bundle_delete_booked':
			return `This bundle is booked for "${p0}" — remove it there first.`;
		case 'bundle_member_booked':
			return `The unit "${p0}" has been booked for "${p1}" — keep the units instead of deleting them.`;
		case 'bundle_member_history':
			return `The unit "${p0}" has been scanned or checked out — keep the units instead of deleting them.`;
		case 'bundle_member_inspected':
			return `The unit "${p0}" has an inspection on record — keep the units instead of deleting them.`;
		case 'bundle_member_billed':
			return `The unit "${p0}" appears on an offer or invoice — keep the units instead of deleting them.`;
		case 'bundle_member_has_accessories':
			return `The unit "${p0}" carries accessories that are not in this bundle — detach them first.`;
		case 'bundle_template_in_use':
			return 'This bundle type still has cases in the pool — delete those first.';

		// Productions
		case 'dates_end_before_start':
			return 'The end date cannot be before the start date.';
		case 'show_end_before_show_start':
			return 'The show end cannot be before the show start.';
		case 'show_start_before_start':
			return 'The show start cannot be before the overall start.';
		case 'show_end_after_end':
			return 'The show end cannot be after the overall end.';
		case 'not_enough_units':
			return `Only ${p0} more unit(s) are available to add.`;
		case 'equipment_copy_same_production':
			return 'A production cannot take over its own equipment.';
		case 'production_cancelled':
			return 'This production has been cancelled — reopen it before booking anything onto it.';
		case 'cabling_same_port':
			return 'A cable needs two different ports.';
		case 'cabling_name_required':
			return 'Please enter a name.';
		case 'cabling_mixed_productions':
			return 'These devices belong to different productions.';
		case 'cabling_product_has_no_ports':
			return `No connectors on ${p0} yet — add them to the product's panel first.`;
		case 'production_already_cancelled':
			return 'This production has already been cancelled.';
		case 'production_not_cancelled':
			return 'This production has not been cancelled.';
		case 'cancellation_reason_required':
			return 'Give a reason for the cancellation.';
		case 'no_draft_loans':
			return 'There is nothing left to request — the list was already sent.';
		case 'rental_terms_not_accepted':
			return `Agree to the rental terms of ${p0} before you ask to borrow from them.`;
		case 'rental_terms_empty':
			return 'The rental terms cannot be empty. Switch them off instead.';
		case 'withdraw_forbidden':
			return 'You need admin rights in the organization that owns these units to withdraw their approval.';
		case 'withdraw_own_unit':
			return 'These units belong to this production’s own organization. Remove them from the list instead.';
		case 'withdrawal_reason_required':
			return 'Say why you are withdrawing the approval.';
		case 'nothing_to_withdraw':
			return 'None of these units is approved and still on the shelf any more — what has been handed out has to come back first.';
		case 'booking_not_pending':
			return 'This request is no longer open — it was withdrawn or has already been answered.';
		case 'pack_not_a_case':
			return 'That is no pack case on this production — scan or pick a case that is booked here.';
		case 'pack_circle':
			return 'A case cannot go into itself or into something packed inside it.';
		case 'kit_swap_started':
			return `${p0} has already been started — scan the units one by one.`;
		case 'kit_swap_not_interchangeable':
			return `${p0} is booked, and ${p1} holds a unit marked not interchangeable — scan ${p0} instead.`;
		case 'kit_swap_unavailable':
			return `${p0} is booked, and ${p1} is out or booked elsewhere at the same time — scan ${p0} instead.`;
		case 'booking_not_approved':
			return `${p0} is not booked and approved on this production — only the production’s own organization can add it.`;

		// Offers and invoices
		case 'offer_immutable':
			return 'This offer is finalized and can no longer be changed.';
		case 'offer_already_finalized':
			return 'This offer has already been finalized.';
		case 'offer_not_finalized':
			return 'Finalize the offer before creating an invoice.';
		case 'offer_no_production':
			return 'This offer is not linked to a production.';
		case 'offer_lines_not_found':
			return 'No offer lines found.';
		case 'offer_lines_mixed':
			return 'Those lines belong to different offers.';
		case 'offer_has_invoice':
			return 'An invoice was already created from this offer.';
		case 'offer_finalized_no_delete':
			return 'A finalized offer cannot be deleted.';
		case 'offer_draft_no_revision':
			return 'A draft offer can still be edited directly.';
		case 'offer_already_current':
			return `${p0} is already the current version of this offer.`;
		case 'offer_not_current_version':
			return `Only the current version, ${p0}, can be invoiced.`;
		case 'invoice_immutable':
			return 'This invoice has been sent and can no longer be changed.';
		case 'invoice_already_finalized':
			return 'This invoice has already been finalized.';
		case 'invoice_no_production':
			return 'This invoice is not linked to a production.';
		case 'invoice_lines_not_found':
			return 'No invoice lines found.';
		case 'invoice_lines_mixed':
			return 'Those lines belong to different invoices.';
		case 'invoice_finalized_no_delete':
			return 'A finalized invoice cannot be deleted.';
		case 'invoice_number_taken':
			return `Invoice number "${p0}" is already taken in this organization.`;
		case 'customer_not_found':
			return 'That customer no longer exists.';
		case 'billing_missing_prices':
			return `No net purchase price set for: ${p0}`;
		case 'billing_missing_rates':
			return `No rental rate set for category: ${p0}`;
		case 'billing_missing_prices_and_rates':
			return `No net purchase price set for: ${p0}. No rental rate set for category: ${p1}`;
		case 'billing_pdf_data_missing':
			return `The PDF cannot be generated. Missing billing data: ${p0}`;
		case 'service_line_not_found':
			return 'That service line no longer exists.';
		case 'line_group_not_found':
			return 'That collective line no longer exists.';
		case 'line_group_label_missing':
			return 'A collective line needs a name.';
		case 'service_category_not_found':
			return 'That service category no longer exists.';
		case 'service_not_found':
			return 'That service no longer exists.';

		// Organisations and users
		case 'org_prefix_invalid':
			return 'The asset ID prefix has to be exactly 3 digits.';
		case 'org_avatar_label_invalid':
			return 'The avatar label has to be exactly 2 letters.';
		case 'org_name_required':
			return 'The organization needs a name.';
		case 'org_color_invalid':
			return 'Pick a color as #RRGGBB.';
		case 'org_iban_invalid':
			return 'This is not a valid IBAN. Check it for a typo.';
		case 'org_bic_invalid':
			return 'This is not a valid BIC. A BIC has 8 or 11 characters.';
		case 'org_prefix_taken':
			return `The asset ID prefix ${p0} is already taken. Pick another one.`;
		case 'org_avatar_label_taken':
			return `The avatar label ${p0} is already taken. Pick another one.`;
		case 'org_color_taken':
			return `The color ${p0} is already taken. Pick another one.`;
		case 'last_org_owner':
			return `The account is the only owner of ${p0}. Make someone else owner or delete the organization first.`;
		case 'last_system_admin':
			return 'The account is the last system admin. Make someone else system admin first.';
		case 'legal_url_invalid':
			return 'Enter the link as a full address starting with https://.';
		case 'dpa_outdated':
			return 'The agreement was changed in the meantime. Please read the current version.';
		case 'dpa_address_required':
			return `Enter the address of ${p0} — it is named as a party to the agreement.`;
		case 'cannot_remove_self':
			return 'You cannot remove yourself from the organization.';
		case 'cannot_change_own_admin':
			return 'You cannot change your own admin status.';
		case 'cannot_delete_own_account':
			return 'You cannot delete your own account.';

		// Sticker sheets
		case 'sticker_config_invalid':
			return `The sticker sheet could not be generated: ${p0}`;

		// Org logo
		case 'org_logo_missing':
			return 'No logo file was sent.';
		case 'org_logo_unsupported':
			return 'A logo has to be a PNG, JPEG, WebP or SVG file.';
		case 'org_logo_too_large':
			return `The logo file is too large (at most ${p0} MB).`;
		case 'org_logo_unreadable':
			return 'The logo file could not be read as an image.';

		// Stocktakes
		case 'stocktake_not_found':
			return 'This stocktake does not exist, or it belongs to another organization.';
		case 'stocktake_closed':
			return `"${p0}" is closed and takes no more counting.`;
		case 'stocktake_not_closed':
			return 'Close the stocktake first.';
		case 'stocktake_empty':
			return 'Nothing matches this selection, so there is nothing to count.';
		case 'stocktake_action_applied':
			return 'This action has already been applied.';
		case 'stocktake_not_your_tick':
			return 'Only whoever counted a unit can change or take back that count.';
		case 'stocktake_not_found_yet':
			return 'This unit has not been counted yet.';
		case 'stocktake_product_not_counted':
			return 'This product is not counted in this stocktake.';
		case 'stocktake_count_changed':
			return 'Your count here was changed on another device in the meantime. It shows the current number now — count again from there.';
		case 'stocktake_invalid_request':
			return 'That location, count or selection is not valid for this stocktake.';
		case 'case_not_a_case':
			return `${p0} is neither in a kit nor has accessories, so there is no case to check.`;

		// Production checks
		case 'check_not_found':
			return 'This check no longer exists.';
		case 'check_closed':
			return 'This check is already closed — start a new one.';
		case 'check_not_your_tick':
			return 'Only whoever ticked a unit can take the tick back.';
		case 'check_receipt_forbidden':
			return 'Only the production’s own organization or its crew can confirm a handover.';
		default: {
			// Exhaustiveness guard — a new code without a message fails to compile here.
			const unhandled: never = code;
			return unhandled;
		}
	}
}
