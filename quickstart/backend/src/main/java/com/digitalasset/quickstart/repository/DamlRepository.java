// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates. All rights reserved.
// SPDX-License-Identifier: 0BSD

package com.digitalasset.quickstart.repository;

import com.digitalasset.quickstart.pqs.Contract;
import com.digitalasset.quickstart.pqs.Pqs;
import com.digitalasset.transcode.java.ContractId;
import com.digitalasset.transcode.java.Template;
import com.digitalasset.transcode.java.Utils;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Repository;
import quickstart_licensing.licensing.appinstall.AppInstall;
import quickstart_licensing.licensing.appinstall.AppInstallRequest;
import quickstart_licensing.licensing.license.License;
import quickstart_licensing.licensing.license.LicenseRenewalRequest;
import splice_api_token_allocation_request_v2.splice.api.token.allocationrequestv2.AllocationRequest;
import splice_api_token_allocation_v2.splice.api.token.allocationv2.Allocation;

/**
 * Repository for accessing active Daml contracts via PQS.
 */
@Repository
public class DamlRepository {

    private final Pqs pqs;

    @Autowired
    public DamlRepository(Pqs pqs) {
        this.pqs = pqs;
    }

    public record LicenseRenewalRequestWithAllocationCid(
            Contract<LicenseRenewalRequest> renewal,
            Optional<ContractId<Allocation>> allocationCid) {
    }

    public record LicenseWithRenewalRequests(
            Contract<License> license,
            List<LicenseRenewalRequestWithAllocationCid> renewals) {
    }

    private <T extends Template> T extractPayload(Class<T> clazz, String payload) {
        return clazz.cast(pqs.getJson2Dto().template(Utils.getTemplateIdByClass(clazz)).convert(payload));
    }

    private <T extends Template> Contract<T> extract(Class<T> clazz, ContractId<T> cid, String payload) {
        return new Contract<>(cid, extractPayload(clazz, payload));
    }

    private <T extends Template> Optional<ContractId<T>> optionalCid(Class<T> clazz, String cid) {
        return Optional.ofNullable(cid).map(ContractId<T>::new);
    }

    private <T extends Template> ContractId<T> cid(Class<T> clazz, String cid) {
        return new ContractId<T>(cid);
    }

    private <T extends Template> String qualifiedName(Class<T> clazz) {
        return Utils.getTemplateIdByClass(clazz).qualifiedName();
    }

    /**
     * Finds active License contracts where the user or provider matches the given party.
     * Matches funded allocations against the active request's settlement and sender specification.
     * Amounts and deadlines are compared by value so equivalent JSON encodings match.
     */
    public CompletableFuture<List<LicenseWithRenewalRequests>> findActiveLicenses(String party) {
        var map = new LinkedHashMap<String, LicenseWithRenewalRequests>();
        String sql = """
                -- Multiple allocations can match one renewal. Pick the first by contract ID.
                SELECT DISTINCT ON (license.contract_id, renewal.contract_id)
                       license.contract_id    AS license_contract_id,
                       license.payload        AS license_payload,
                       renewal.contract_id    AS renewal_contract_id,
                       renewal.payload        AS renewal_payload,
                       allocation.contract_id AS allocation_contract_id
                FROM active(?) license
                LEFT JOIN active(?) renewal ON
                    license.payload->>'uuid' = renewal.payload->>'uuid'
                    AND license.payload->>'licenseNum' = renewal.payload->>'licenseNum'
                    AND license.payload->>'user' = renewal.payload->>'user'
                    AND license.payload->>'provider' = renewal.payload->>'provider'
                LEFT JOIN active(?) request_view ON request_view.contract_id = renewal.contract_id
                LEFT JOIN active(?) allocation ON
                    (request_view.payload->'allocations'->0->>'admin') = ANY(allocation.signatories)
                    AND allocation.payload->'settlement' = request_view.payload->'settlement'
                    AND (allocation.payload->'allocation' #- '{transferLegSides,0,amount}' #- '{settlementDeadline}') =
                        (request_view.payload->'allocations'->0 #- '{transferLegSides,0,amount}' #- '{settlementDeadline}')
                    AND (allocation.payload->'allocation'->'transferLegSides'->0->>'amount')::numeric =
                        (request_view.payload->'allocations'->0->'transferLegSides'->0->>'amount')::numeric
                    AND (allocation.payload->'allocation'->>'settlementDeadline')::timestamptz =
                        (request_view.payload->'allocations'->0->>'settlementDeadline')::timestamptz
                WHERE license.payload->>'user' = ? OR license.payload->>'provider' = ?
                ORDER BY license.contract_id, renewal.contract_id, allocation.contract_id
                """;
        return pqs.query(sql, rs -> {
                    var licenseId = rs.getString("license_contract_id");
                    if (!map.containsKey(licenseId)) {
                        map.put(licenseId,
                                new LicenseWithRenewalRequests(
                                        extract(License.class, cid(License.class, licenseId), rs.getString("license_payload")),
                                        new java.util.ArrayList<>()
                                )
                        );
                    }
                    var renewalCid = optionalCid(LicenseRenewalRequest.class, rs.getString("renewal_contract_id"));
                    if (renewalCid.isPresent()) {
                        map.get(licenseId).renewals.add(new LicenseRenewalRequestWithAllocationCid(
                                        extract(LicenseRenewalRequest.class, renewalCid.get(), rs.getString("renewal_payload")),
                                        optionalCid(Allocation.class, rs.getString("allocation_contract_id"))
                                )
                        );
                    }
                },
                qualifiedName(License.class),
                qualifiedName(LicenseRenewalRequest.class),
                qualifiedName(AllocationRequest.class),
                qualifiedName(Allocation.class),
                party,
                party
        ).thenApply(v -> new java.util.ArrayList<>(map.values()));
    }

    /**
     * Fetches a License contract by contract ID.
     */
    public CompletableFuture<Optional<Contract<License>>> findLicenseById(String contractId) {
        return pqs.contractByContractId(License.class, contractId);
    }

    public CompletableFuture<Optional<Contract<LicenseRenewalRequest>>> findActiveLicenseRenewalRequestById(String contractId) {
       return pqs.contractByContractId(LicenseRenewalRequest.class, contractId);
    }

    public CompletableFuture<Optional<Contract<Allocation>>> findActiveAllocationById(String contractId) {
        return pqs.contractByContractId(Allocation.class, contractId);
    }

    public CompletableFuture<Optional<Contract<AllocationRequest>>> findActiveAllocationRequestById(String contractId) {
        return pqs.contractByContractId(AllocationRequest.class, contractId);
    }

    /**
     * Fetches an AppInstall contract by contract ID.
     */
    public CompletableFuture<Optional<Contract<AppInstall>>> findAppInstallById(String contractId) {
        return pqs.contractByContractId(AppInstall.class, contractId);
    }

    /**
     * Fetches an AppInstallRequest contract by contract ID.
     */
    public CompletableFuture<Optional<Contract<AppInstallRequest>>> findAppInstallRequestById(String contractId) {
        return pqs.contractByContractId(AppInstallRequest.class, contractId);
    }

    /**
     * Finds all active AppInstall contracts.
     */
    public CompletableFuture<List<Contract<AppInstall>>> findActiveAppInstalls() {
        return pqs.active(AppInstall.class);
    }

    /**
     * Finds all active AppInstallRequest contracts.
     */
    public CompletableFuture<List<Contract<AppInstallRequest>>> findActiveAppInstallRequests() {
        return pqs.active(AppInstallRequest.class);
    }
}
