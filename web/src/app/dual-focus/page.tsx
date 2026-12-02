import { BreadcrumbItem, Breadcrumbs } from "@astryxdesign/core/Breadcrumbs";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Section } from "@astryxdesign/core/Section";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import type { Metadata } from "next";
import { DualFocusCropEditor } from "@/components/DualFocusCrop/DualFocusCropEditor";
import { ScissorsGlyph } from "@/components/StudioIcons";

export const metadata: Metadata = {
  title: "Dual Focus Crop — Chop Shop",
  description:
    "Select two independent crop regions from any video and composite them into a live-previewed 9:16 vertical short.",
};

export default async function DualFocusPage({
  searchParams,
}: {
  searchParams: Promise<{ jobId?: string; fileName?: string }>;
}) {
  const { jobId, fileName } = await searchParams;

  return (
    <VStack
      gap={6}
      paddingBlock={6}
      paddingBlockEnd={10}
      paddingInline={4}
      maxWidth={1360}
      width="100%"
      className="mx-auto sm:px-6 lg:px-8"
    >
      <Section variant="transparent" padding={0}>
        <VStack gap={3}>
          <Breadcrumbs>
            <BreadcrumbItem href="/">Overview</BreadcrumbItem>
            <BreadcrumbItem isCurrent>Dual Focus Crop</BreadcrumbItem>
          </Breadcrumbs>

          <VStack gap={1.5} maxWidth={720}>
            <HStack gap={2} align="center">
              <Icon icon={ScissorsGlyph} size="sm" color="accent" />
              <Text type="label" color="accent">
                DUAL REGION 9:16 COMPOSITOR
              </Text>
            </HStack>
            <Heading level={1} type="display-2">
              Dual Focus Crop
            </Heading>
            <Text type="large" color="secondary">
              Frame two independent source regions (such as facecam and gameplay or speaker and screen),
              preview the vertical 9:16 composition in real time, and render through the studio pipeline.
            </Text>
          </VStack>
        </VStack>
      </Section>

      <Section variant="transparent" padding={0}>
        <DualFocusCropEditor initialJobId={jobId} initialFileName={fileName} />
      </Section>
    </VStack>
  );
}
