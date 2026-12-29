import React from "react";
import {
  ActionIcon,
  Alert,
  Group,
  List,
  Stack,
  TextInput,
  Tooltip,
  Text,
} from "@mantine/core";
import { CopyButton } from "@/components/common/copy-button.tsx";
import { IconCheck, IconCopy, IconInfoCircle } from "@tabler/icons-react";
import { Helmet } from "react-helmet-async";
import { useTranslation } from "react-i18next";
import { useAtom } from "jotai";
import SettingsTitle from "@/components/settings/settings-title";
import { getAppName } from "@/lib/config";
import { workspaceAtom } from "@/features/user/atoms/current-user-atom.ts";
import { MCP_READONLY_TOOLS } from "@/ee/ai/mcp-tools";
import { McpTokenManager } from "@/ee/mcp/components/mcp-token-manager";
import { useMcpConfigQuery } from "@/ee/mcp/queries/mcp-token-query";

export default function UserMcpTokens() {
  const { t } = useTranslation();
  const [workspace] = useAtom(workspaceAtom);
  const { data: config } = useMcpConfigQuery();

  const mcpUrl = config?.endpoint || `${window.location.origin}/mcp`;
  const serverEnabled = config?.serverEnabled ?? false;
  const workspaceEnabled = workspace?.settings?.ai?.mcp === true;
  const isEnabled = serverEnabled && workspaceEnabled;

  return (
    <>
      <Helmet>
        <title>
          {t("MCP access")} - {getAppName()}
        </title>
      </Helmet>

      <SettingsTitle title={t("MCP access")} />

      <Stack gap="lg">
        {!isEnabled && (
          <Alert
            icon={<IconInfoCircle />}
            title={t("MCP is not available yet")}
            color="yellow"
          >
            {t(
              "Ask your workspace administrator to enable MCP in AI settings before creating a token.",
            )}
          </Alert>
        )}

        <div>
          <Text size="sm" c="dimmed" mb="xs">
            {t(
              "Create a read-only MCP token and give its value to your AI client. The token acts as your account, so it can only read pages you can see.",
            )}
          </Text>

          <Text size="sm" fw={500} mb={4}>
            {t("MCP Server URL")}
          </Text>
          <Group gap="xs">
            <TextInput value={mcpUrl} readOnly style={{ flex: 1 }} />
            <CopyButton value={mcpUrl} timeout={2000}>
              {({ copied, copy }) => (
                <Tooltip
                  label={copied ? t("Copied") : t("Copy")}
                  withArrow
                  position="right"
                >
                  <ActionIcon
                    color={copied ? "teal" : "gray"}
                    variant="subtle"
                    onClick={copy}
                  >
                    {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
                  </ActionIcon>
                </Tooltip>
              )}
            </CopyButton>
          </Group>

          <Text size="sm" fw={500} mt="md" mb={4}>
            {t("Client auth header")}
          </Text>
          <TextInput
            value="Authorization: Bearer <MCP token>"
            readOnly
            style={{ flex: 1 }}
          />

          <Text size="sm" fw={500} mt="md" mb={4}>
            {t("Read-only tools")}
          </Text>
          <List size="sm" spacing={2}>
            {MCP_READONLY_TOOLS.map((tool) => (
              <List.Item key={tool}>
                <Text size="sm" c="dimmed" span ff="monospace">
                  {tool}
                </Text>
              </List.Item>
            ))}
          </List>
        </div>

        <div>
          <Text size="md" mb="xs">
            {t("MCP tokens")}
          </Text>
          <McpTokenManager disabled={!isEnabled} />
        </div>
      </Stack>
    </>
  );
}
