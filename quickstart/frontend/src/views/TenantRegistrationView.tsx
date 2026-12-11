// Copyright (c) 2026, Digital Asset (Switzerland) GmbH and/or its affiliates.
// SPDX-License-Identifier: 0BSD

import React, { useEffect, useState } from 'react'
import {
    useTenantRegistrationStore
} from '../stores/tenantRegistrationStore'
import type { TenantRegistrationRequest } from "../openapi.d.ts"
import { useToast } from '../stores/toastStore';
import api from '../api';
import { Client, FeatureFlags } from "../openapi";
import { Button } from '../components/Button';
import { Input, Label } from '../components/Form';
import { Page, PageBody } from '../components/Page';
import { Table, Td, Th } from '../components/Table';

const TenantRegistrationView: React.FC = () => {
    const {
        registrations,
        fetchTenantRegistrations,
        createTenantRegistration,
        deleteTenantRegistration,
    } = useTenantRegistrationStore()

    const [formData, setFormData] = useState<TenantRegistrationRequest>({
        tenantId: '',
        partyId: '',
        clientId: '',
        issuerUrl: '',
        walletUrl: '',
        users: []
    })

    const toast = useToast();
    const [featureFlags, setFeatureFlags] = useState<FeatureFlags | null>(null);

    const fetchFeatureFlags = async () => {
        try {
            const client: Client = await api.getClient();
            const response = await client.getFeatureFlags();
            setFeatureFlags(response.data);
        } catch (error) {
            toast.displayError('Error fetching feature flags');
        }
    };

    useEffect(() => {
        fetchFeatureFlags();
        fetchTenantRegistrations()
    }, [fetchTenantRegistrations])

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target
        setFormData((prev) => ({
            ...prev,
            [name]: name === 'users' ? value.split(',').map(user => user.trim()) : value,
        }))
    }

    // Validation driven by feature flags
    const validate = (): string | null => {
        const t = formData.tenantId.trim()
        const p = formData.partyId.trim()
        if (!t) return 'Tenant ID is required'
        if (!p) return 'Party ID is required'

        if (featureFlags?.authMode === 'oauth2') {
            if (!formData.clientId?.trim()) return 'Client ID is required (OAuth2)'
            if (!formData.issuerUrl?.trim()) return 'Issuer URL is required (OAuth2)'
        }

        if (featureFlags?.authMode === 'shared-secret') {
            if (!formData.users || formData.users.length === 0) {
                return 'At least one user is required (Shared Secret)'
            }
        }
        return null
    }

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault()
        const error = validate()
        if (error) {
            toast.displayError(error)
            return
        }
        await createTenantRegistration(formData)
        setFormData({
            tenantId: '',
            partyId: '',
            clientId: '',
            issuerUrl: '',
            walletUrl: '',
            users: []
        })
    }

    const handleDelete = async (tenantId: string) => {
        if (window.confirm('Are you sure you want to delete this tenant registration?')) {
            await deleteTenantRegistration(tenantId)
        }
    }

    const usersValue = Array.isArray(formData.users)
        ? formData.users.join(', ')
        : (formData.users ?? '');

    return (
        <Page
            title="Tenants"
            subtitle="Tenant registrations"
        >
            <PageBody>
                <form
                    onSubmit={handleSubmit}
                    className="flex max-w-2xl flex-col gap-3"
                >
                    <Field
                        id="tenantId"
                        label="Tenant ID:"
                    >
                        <Input
                            type="text"
                            id="tenantId"
                            name="tenantId"
                            value={formData.tenantId}
                            onChange={handleChange}
                            required
                        />
                    </Field>
                    <Field
                        id="partyId"
                        label="Party ID:"
                    >
                        <Input
                            type="text"
                            id="partyId"
                            name="partyId"
                            value={formData.partyId}
                            onChange={handleChange}
                            required
                        />
                    </Field>
                    {featureFlags?.authMode === 'oauth2' && (
                        <>
                            <Field
                                id="clientId"
                                label="Client ID:"
                            >
                                <Input
                                    type="text"
                                    id="clientId"
                                    name="clientId"
                                    value={formData.clientId}
                                    onChange={handleChange}
                                    required
                                />
                            </Field>
                            <Field
                                id="issuerUrl"
                                label="Issuer URL:"
                            >
                                <Input
                                    type="text"
                                    id="issuerUrl"
                                    name="issuerUrl"
                                    value={formData.issuerUrl}
                                    onChange={handleChange}
                                    required
                                />
                            </Field>
                        </>
                    )}
                    <Field
                        id="walletUrl"
                        label="Wallet URL:"
                    >
                        <Input
                            type="text"
                            id="walletUrl"
                            name="walletUrl"
                            value={formData.walletUrl}
                            onChange={handleChange}
                        />
                    </Field>
                    {featureFlags?.authMode === 'shared-secret' && (
                        <Field
                            id="users"
                            label="Users (comma-separated):"
                        >
                            <Input
                                type="text"
                                id="users"
                                name="users"
                                value={usersValue}
                                onChange={handleChange}
                            />
                        </Field>
                    )}
                    <div>
                        <Button
                            type="submit"
                            variant="primary"
                        >
                            Submit
                        </Button>
                    </div>
                </form>

                <div className="mt-4">
                    <h2 className="mb-3 text-xl font-bold">Existing Tenant Registrations</h2>
                    <Table>
                        <thead>
                            <tr>
                                <Th>Tenant ID</Th>
                                <Th>Party ID</Th>
                                {featureFlags?.authMode === 'oauth2' && (
                                    <>
                                        <Th>Client ID</Th>
                                        <Th>Issuer URL</Th>
                                    </>
                                )}
                                <Th>Wallet URL</Th>
                                {featureFlags?.authMode === 'shared-secret' && <Th>Users</Th>}
                                <Th>Actions</Th>
                            </tr>
                        </thead>
                        <tbody>
                            {registrations.map((registration, index) => (
                                <tr key={index}>
                                    <Td overflow="nowrap">{registration.tenantId}</Td>
                                    <Td overflow="nowrap">{registration.partyId}</Td>
                                    {featureFlags?.authMode === 'oauth2' && (
                                        <>
                                            <Td overflow="nowrap">{registration.clientId}</Td>
                                            <Td overflow="nowrap">{registration.issuerUrl}</Td>
                                        </>
                                    )}
                                    <Td overflow="nowrap">{registration.walletUrl}</Td>
                                    {featureFlags?.authMode === 'shared-secret' && (
                                        <Td overflow="nowrap">{registration.users}</Td>
                                    )}
                                    <Td overflow="nowrap">
                                        <Button
                                            variant="danger"
                                            disabled={registration.internal}
                                            onClick={() => handleDelete(registration.tenantId)}
                                        >
                                            Delete
                                        </Button>
                                    </Td>
                                </tr>
                            ))}
                        </tbody>
                    </Table>
                </div>
            </PageBody>
        </Page>
    );
};

const Field: React.FC<{ id: string; label: string; children: React.ReactNode }> = ({
    id,
    label,
    children,
}) => (
    <div className="flex flex-col gap-1">
        <Label htmlFor={id}>{label}</Label>
        {children}
    </div>
);

export default TenantRegistrationView;
