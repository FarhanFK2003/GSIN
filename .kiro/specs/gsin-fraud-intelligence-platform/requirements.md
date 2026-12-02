# Requirements Document

## Introduction

The Global Scam Intelligence Network (GSIN) is an AI-powered fraud intelligence platform that transforms isolated scam reports into connected intelligence. Analysts and investigators currently see each scam incident in isolation; GSIN discovers and explains relationships between separate incidents by extracting structured indicators from submitted evidence, comparing those indicators across reports, and presenting the resulting intelligence as an interactive, explainable fraud network.

The MVP targets a hackathon demonstration using three synthetic investment scam reports that deliberately share websites, phone numbers, social media accounts, and company identities. The platform must show how GSIN discovers connections between these reports and presents an explainable investigation graph.

The implementation stack is Next.js with TypeScript, Tailwind CSS, Supabase (PostgreSQL, authentication, storage), a cloud-based AI API for extraction and summaries, Cytoscape.js for graph visualization, and Vercel for deployment.

## Glossary

- **GSIN Platform**: The web application described in this document.
- **Scam Report**: A submission describing a single scam incident, containing a description, indicators, and evidence files.
- **Indicator**: A structured, typed piece of intelligence extracted or entered from a scam report (e.g., URL, phone number, social media account, company identity, crypto wallet address).
- **Evidence**: Any file or textual material attached to a scam report (screenshots, chat logs, emails, documents).
- **Extraction Service**: The cloud-based AI API component that reads evidence and report text and returns structured indicators.
- **Relationship**: A discovered connection between two or more scam reports based on one or more shared indicators, presented with its supporting evidence. Every Relationship has a relationship_type of exact_match or similarity_lead.
- **Relationship Type**: The classification of a Relationship: exact_match (identical normalized indicator shared between reports) or similarity_lead (similar but non-identical indicators, presented as an unconfirmed potential lead).
- **Extraction Method**: The recorded origin of an indicator, consisting of the AI model/service identifier used, or "manual entry" for Analyst-entered indicators.
- **Independent Sources**: Supporting indicators that originate in reports authored by different Analysts and drawn from distinct evidence files.
- **MVP Core**: The smallest complete end-to-end demonstration: three synthetic reports, structured indicators, normalization, exact matching, similarity leads, the interactive Investigation Graph, and evidence inspection.
- **Normalization Rule**: The transformation applied to an indicator before comparison (e.g., URL canonicalization, phone number formatting to E.164).
- **Corroboration Level**: The verification state of an indicator or relationship: unverified, corroborated (automated confidence backed by independent supporting evidence), human-reviewed (explicitly confirmed by an Analyst), disputed, or invalidated.
- **Investigation Graph**: The interactive network visualization (rendered with Cytoscape.js) showing scam reports and indicators as nodes and relationships as edges.
- **Investigation Report**: A consolidated, AI-summarized document describing a set of related scam reports and the evidence linking them.
- **Analyst**: An authenticated user of the GSIN Platform who submits scam reports, reviews extracted indicators, and conducts investigations.
- **Synthetic Data**: Fabricated demonstration data created for the hackathon, not representing real people or organizations.

## Requirements

### Requirement 1: Scam Report Submission

**User Story:** As an Analyst, I want to submit a scam report with a description, URLs, phone numbers, and evidence, so that the incident is recorded with all its source material.

#### Acceptance Criteria

1. WHEN an Analyst submits a completed scam report form, THE GSIN Platform SHALL store the report with its description, any entered URLs, phone numbers, and attached evidence files.
2. WHEN an Analyst attaches evidence files to a scam report, THE GSIN Platform SHALL store the files in Supabase storage and link each file to the originating report.
3. WHEN a report is submitted without any attachments, THE GSIN Platform SHALL accept and store the text-only report.
4. THE GSIN Platform SHALL require the Analyst to be authenticated before creating a scam report.
5. IF a submitted report omits a required description, THEN THE GSIN Platform SHALL reject the submission and display a validation error identifying the missing field.

### Requirement 2: AI-Assisted Indicator Extraction

**User Story:** As an Analyst, I want the Extraction Service to read my report and evidence and extract structured indicators, so that I do not have to manually transcribe every URL, phone number, and identity.

#### Acceptance Criteria

1. WHEN a scam report containing evidence is submitted, THE GSIN Platform SHALL send the report text and evidence content to the Extraction Service and store the returned structured indicators.
2. THE Extraction Service SHALL extract at minimum these indicator types: URL, phone number, social media account, company identity, and crypto wallet address.
3. WHEN the Extraction Service returns indicators, THE GSIN Platform SHALL record for each indicator the report and evidence file it was extracted from (source report linkage).
4. WHEN the Extraction Service returns an indicator with low confidence, THE GSIN Platform SHALL mark the indicator as unverified and flag it for Analyst review.
5. IF the Extraction Service fails or returns an error, THEN THE GSIN Platform SHALL preserve the submitted report and display an extraction failure message to the Analyst.
6. WHEN an Analyst edits a proposed indicator, THE GSIN Platform SHALL store the correction while retaining the original extraction as provenance.
7. WHEN an indicator is stored, THE GSIN Platform SHALL record for that indicator a source report reference, an evidence reference, an extraction method (identifying the AI model/service used, or "manual entry" for Analyst-entered indicators), an extraction timestamp, and a review status.
8. WHEN an Analyst manually enters an indicator without AI extraction, THE GSIN Platform SHALL record the extraction method as manual entry together with the Analyst identifier and entry timestamp.

### Requirement 3: Cross-Report Comparison

**User Story:** As an Analyst, I want the platform to compare indicators across all stored scam reports, so that incidents sharing websites, phone numbers, or identities are linked automatically.

#### Acceptance Criteria

1. WHEN a new scam report is stored, THE GSIN Platform SHALL compare the new report's indicators against indicators of all existing reports.
2. WHEN two reports share an identical normalized indicator, THE GSIN Platform SHALL create or update a Relationship between the two reports referencing that indicator.
3. THE GSIN Platform SHALL normalize indicators before comparison (e.g., URL canonicalization, phone number formatting to E.164) so that format differences do not hide matches.
4. THE GSIN Platform SHALL store, for every discovered Relationship, the following provenance fields: the relationship_type (exact_match or similarity_lead), the shared indicator or indicators that produced the Relationship together with the source reports of each indicator, the normalization rule or similarity algorithm used to discover the match, the discovery timestamp, and the initial review status.
5. IF no matching indicator exists for a new report, THEN THE GSIN Platform SHALL record the report as unconnected without creating any Relationship.
6. WHEN the GSIN Platform creates a Relationship, THE GSIN Platform SHALL assign a relationship_type of exact_match when the two indicators share an identical normalized value, and SHALL assign a relationship_type of similarity_lead when indicators are similar but not identical.

### Requirement 4: Explainable Relationship Discovery

**User Story:** As an Analyst, I want every discovered relationship to show its supporting evidence, so that I can judge whether a lead is credible before acting on it.

#### Acceptance Criteria

1. WHEN the GSIN Platform displays a Relationship, THE GSIN Platform SHALL display the Relationship's type (exact_match or similarity_lead), the specific shared indicators supporting it, and links to their source reports and evidence.
2. THE GSIN Platform SHALL label similarity_lead Relationships (e.g., similar but non-identical URLs or descriptions) as potential leads, visually and textually distinct from exact_match Relationships, and SHALL NOT present similarity_lead Relationships as confirmed connections.
3. WHEN an Analyst selects a Relationship in the Investigation Graph, THE GSIN Platform SHALL show in a detail panel the Relationship's supporting evidence, its type, and the recorded explanation of how the match was discovered (normalized values, match method).
4. THE GSIN Platform SHALL assign every indicator and Relationship a Corroboration Level of unverified, corroborated, human-reviewed, disputed, or invalidated, where corroborated (automated confidence from independent evidence) and human-reviewed (explicit Analyst confirmation) are distinct statuses.
5. WHEN an indicator reaches corroborated status, THE GSIN Platform SHALL have verified that the indicator is supported by at least two independent sources, where independence means the supporting indicators originate in reports authored by different Analysts and drawn from distinct evidence files.
6. WHEN an indicator is supported by reports that do not meet the independence conditions of criterion 4.5, THEN THE GSIN Platform SHALL keep the indicator at unverified status and display to the Analyst the reason independence was not met (shared Analyst or shared evidence file).
7. WHEN an Analyst explicitly confirms an indicator or Relationship, THE GSIN Platform SHALL set its Corroboration Level to human-reviewed and SHALL record the confirming Analyst's identity and the confirmation timestamp.
8. WHEN an Analyst marks a Relationship as disputed or invalidated, THE GSIN Platform SHALL record the Analyst's decision and display the updated Corroboration Level.

### Requirement 5: MVP Core Scope and Priority

**User Story:** As a hackathon demonstrator, I want the smallest complete end-to-end demonstration prioritized above all other capabilities, so that a working core is guaranteed even if secondary features are incomplete.

#### Acceptance Criteria

1. THE MVP Core SHALL consist of, and be demonstrable end-to-end: three synthetic scam reports loaded via the seed script, structured indicator extraction, indicator normalization, exact_match relationship discovery, similarity_lead relationship discovery, the interactive Investigation Graph, and evidence inspection for any displayed Relationship.
2. WHEN the MVP Core is incomplete, THE GSIN Platform development SHALL prioritize completing the MVP Core over secondary capabilities (including investigation report generation, dashboard analytics, bulk operations, and non-essential integrations).
3. WHEN the MVP Core is executed against the seeded synthetic data, THE GSIN Platform SHALL demonstrate the complete chain from report submission through extraction, matching, and graph display without error within a single demonstration session.
4. THE GSIN Platform SHALL treat all capabilities outside the MVP Core as secondary, and each secondary capability SHALL be scheduled so that its loss does not break the MVP Core chain.

### Requirement 6: Interactive Fraud Network Visualization

**User Story:** As an Analyst, I want an interactive network graph of scam reports and indicators, so that I can explore connections visually.

#### Acceptance Criteria

1. THE GSIN Platform SHALL render an Investigation Graph using Cytoscape.js in which scam reports and indicators are nodes and Relationships are edges.
2. WHEN an Analyst clicks a node or edge in the Investigation Graph, THE GSIN Platform SHALL display a detail panel with the item's source report, Corroboration Level, and supporting evidence.
3. THE GSIN Platform SHALL visually distinguish node types (report, indicator category) and edge types (exact match, similarity lead) with distinct styles.
4. WHEN an Analyst pans, zooms, or re-layouts the Investigation Graph, THE GSIN Platform SHALL update the display without losing the current selection context.
5. THE GSIN Platform SHALL visually distinguish indicators that have been disputed or invalidated from active indicators in the Investigation Graph.

### Requirement 7: Investigation Dashboard and Reports

**User Story:** As an Analyst, I want a dashboard and consolidated investigation reports, so that I can review connected intelligence and share findings.

#### Acceptance Criteria

1. THE GSIN Platform SHALL provide an Investigation Dashboard listing scam reports, recently discovered Relationships, and indicators grouped by Corroboration Level.
2. WHEN an Analyst selects a set of related reports, THE GSIN Platform SHALL generate a consolidated Investigation Report summarizing the reports, the indicators linking them, and the supporting evidence.
3. WHEN generating an Investigation Report, IF the Extraction Service (AI API) summary does not include citations to the underlying shared indicators and source reports, THEN THE GSIN Platform SHALL block generation of the Investigation Report and display an error to the Analyst.
4. THE GSIN Platform SHALL present, within every Investigation Report, similarity-based Relationships as potential leads rather than confirmed facts.
5. THE GSIN Platform SHALL allow the Analyst to view and download a generated Investigation Report.

### Requirement 8: Source Traceability of Indicators

**User Story:** As an Analyst, I want every extracted indicator to retain its source report, so that intelligence is never disconnected from its origin.

#### Acceptance Criteria

1. THE GSIN Platform SHALL store, for every indicator, the following provenance fields: a source report reference, an evidence reference, the extraction method (AI model/service identifier or manual entry), the extraction timestamp, and the current review status.
2. WHEN an indicator is displayed anywhere in the GSIN Platform, THE GSIN Platform SHALL provide a link or reference to its source report and evidence.
3. THE GSIN Platform SHALL store, for every Relationship, the indicators producing it, the discovery method (normalization rule or similarity algorithm), the discovery timestamp, and the current review status.
4. THE GSIN Platform SHALL prevent deletion of a source report while indicators from that report are referenced by active Relationships.

### Requirement 9: Synthetic Demonstration Data

**User Story:** As a hackathon demonstrator, I want three synthetic investment scam reports with deliberately shared indicators, so that the platform's discovery capabilities can be demonstrated safely.

#### Acceptance Criteria

1. THE GSIN Platform SHALL ship with a seed script that loads three synthetic investment scam reports.
2. THE Synthetic Data SHALL present the three reports as individually distinct fictional investment scam incidents, each with its own fabricated narrative, victim perspective, and evidence set (at least one evidence file per report).
3. THE Synthetic Data SHALL include shared fabricated websites, phone numbers, social media accounts, and company identities appearing across the three reports, producing exact_match Relationships.
4. THE Synthetic Data SHALL include at least one similarity-only connection between two reports (e.g., near-identical URLs differing only in subdomain or top-level domain), producing a similarity_lead Relationship.
5. THE Synthetic Data SHALL use fabricated names, domains, and contact details that do not correspond to real organizations or individuals.
6. WHEN the seed data is loaded into a fresh environment, THE GSIN Platform SHALL discover both exact_match and similarity_lead Relationships between the three reports without manual intervention.

### Requirement 10: Privacy and Safety Guardrails

**User Story:** As a platform owner, I want guardrails against automated accusation of individuals, so that GSIN presents intelligence without defaming real people.

#### Acceptance Criteria

1. THE GSIN Platform SHALL present all Relationships and identities as investigative leads with supporting evidence, and SHALL present similarity-based connections as unconfirmed.
2. WHEN generating any Investigation Report, THE GSIN Platform SHALL include a disclaimer that findings are leads, not legal determinations, and no automated accusation of criminal activity is made.
3. THE GSIN Platform SHALL require human Analyst review before any Corroboration Level is upgraded to human-reviewed.
4. THE GSIN Platform SHALL NOT automatically publish, broadcast, or transmit accusations against any identified individual to external parties.

### Requirement 11: Authentication and Access

**User Story:** As a platform owner, I want authenticated access to the platform, so that only authorized Analysts can submit and review intelligence.

#### Acceptance Criteria

1. THE GSIN Platform SHALL provide email-based sign-in and sign-up using Supabase authentication.
2. WHEN an unauthenticated visitor accesses any report, graph, or dashboard page, THE GSIN Platform SHALL redirect the visitor to the sign-in page.
3. THE GSIN Platform SHALL associate every created report, indicator edit, and Corroboration Level change with the authenticated Analyst who performed it.

### Requirement 12: Technology Stack Conformance (Non-Functional)

**User Story:** As a developer, I want the platform built on the agreed stack, so that the MVP is maintainable and deployable for the hackathon.

#### Acceptance Criteria

1. THE GSIN Platform SHALL be implemented as a Next.js application written in TypeScript.
2. THE GSIN Platform SHALL use Tailwind CSS for styling.
3. THE GSIN Platform SHALL use Supabase PostgreSQL for data storage, Supabase Auth for authentication, and Supabase Storage for evidence files.
4. THE GSIN Platform SHALL use Cytoscape.js for the Investigation Graph.
5. THE GSIN Platform SHALL deploy to Vercel.

### Requirement 13: Performance and Responsiveness (Non-Functional)

**User Story:** As an Analyst, I want responsive pages and a fluid graph, so that investigation work is not slowed by the tool.

#### Acceptance Criteria

1. WHEN the Investigation Dashboard or Investigation Graph is opened with the MVP-scale dataset (three reports and their indicators), THE GSIN Platform SHALL render the primary view within 3 seconds on a standard broadband connection.
2. WHEN the Analyst interacts with the Investigation Graph (pan, zoom, select), THE GSIN Platform SHALL respond within 500 milliseconds.
3. THE GSIN Platform SHALL remain functional in the latest stable versions of Chrome, Edge, Firefox, and Safari.

### Requirement 14: Data Integrity and Provenance (Non-Functional)

**User Story:** As an Analyst, I want reliable storage of reports, indicators, and relationships, so that intelligence is never silently lost or altered.

#### Acceptance Criteria

1. THE GSIN Platform SHALL persist reports, indicators, Relationships, evidence references, and Corroboration Levels in PostgreSQL with referential integrity enforced by the database.
2. WHEN any indicator, report, or Relationship record is created or modified, THE GSIN Platform SHALL retain provenance consisting of, and queryable as, the acting Analyst (or system process) identifier, the UTC timestamp, and the source material involved; for indicators, provenance SHALL additionally include the extraction method, and for Relationships the discovery method.
3. WHEN the AI extraction or report-generation API is unavailable, THEN THE GSIN Platform SHALL retain all previously stored data unchanged.

### Requirement 15: Security (Non-Functional)

**User Story:** As a platform owner, I want platform data secured, so that evidence and intelligence are protected from unauthorized access.

#### Acceptance Criteria

1. THE GSIN Platform SHALL enforce row-level access control so that authenticated Analysts can read and create intelligence data, and only the platform's service layer can modify shared reference data.
2. THE GSIN Platform SHALL store all credentials and API keys for the AI API and Supabase in environment variables, and SHALL NOT embed secrets in source code.
3. THE GSIN Platform SHALL serve all traffic over HTTPS.
4. THE GSIN Platform SHALL validate and constrain uploaded evidence files by allowed type and maximum size before they are accepted and stored as evidence. Uploaded bytes awaiting validation SHALL be held only in a private quarantine store that is not accessible to Analysts, SHALL NOT be treated as evidence, and SHALL be deleted if they fail validation or are never finalized.
