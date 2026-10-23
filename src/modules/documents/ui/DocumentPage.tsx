import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useLocation, useParams } from "react-router";
import { useServices } from "@/app/app-context";
import { toAppError, type AppError } from "@/core/errors";
import { DOCUMENT_TYPES } from "@/modules/company";
import type { CommercialDocument, DocumentDraftInput, DocumentType } from "../domain/model";
import { versionToInput } from "../domain/text";
import { DocumentEditor } from "./DocumentEditor";
import { DocumentView } from "./DocumentView";

export type DocumentNotice = "saved" | "finalized" | null;

function noticeOf(state: unknown): DocumentNotice {
  if (typeof state !== "object" || state === null || !("notice" in state)) return null;
  const notice = state.notice;
  return notice === "saved" || notice === "finalized" ? notice : null;
}

function Loading() {
  const { t } = useTranslation();
  return <p className="mx-auto max-w-5xl text-zinc-500">{t("common.loading")}</p>;
}

function Failure({ error }: { error: AppError }) {
  const { t } = useTranslation();
  return (
    <p role="alert" className="mx-auto max-w-5xl text-red-700">
      {t(error.messageKey, error.params)}
    </p>
  );
}

function NewDocument({ type }: { type: DocumentType }) {
  const { documents } = useServices();
  const [input, setInput] = useState<DocumentDraftInput | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    let active = true;
    void documents.newDraft(type).then(
      (defaults) => {
        if (active) setInput(defaults);
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [documents, type]);

  if (error) return <Failure error={error} />;
  if (!input) return <Loading />;
  return <DocumentEditor type={type} documentId={null} initial={input} notice={null} />;
}

function ExistingDocument({ id, notice }: { id: string; notice: DocumentNotice }) {
  const { documents } = useServices();
  const [document, setDocument] = useState<CommercialDocument | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  useEffect(() => {
    let active = true;
    void documents.get(id).then(
      (loaded) => {
        if (active) setDocument(loaded);
      },
      (cause: unknown) => {
        if (active) setError(toAppError(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [documents, id]);

  if (error) return <Failure error={error} />;
  if (!document) return <Loading />;
  if (document.status === "FINALIZED" && document.trashedAt === null && document.revision) {
    return (
      <DocumentEditor
        type={document.type}
        documentId={document.id}
        initial={versionToInput(document.revisionCustomerId ?? document.customerId, document.revision)}
        issuedCustomerId={document.customerId}
        notice={notice}
        revisionOf={document.displayNumber ?? ""}
      />
    );
  }
  if (document.status === "DRAFT") {
    return (
      <DocumentEditor
        type={document.type}
        documentId={document.id}
        initial={{ ...versionToInput(document.customerId, document.version), number: document.requestedNumber ?? "" }}
        notice={notice}
      />
    );
  }
  return <DocumentView document={document} notice={notice} onChange={setDocument} />;
}

/** /documents/new/:documentType opens an empty draft; /documents/:documentId opens a draft or an issued document. */
export function DocumentPage() {
  const { documentId, documentType } = useParams();
  const location = useLocation();
  if (documentId) return <ExistingDocument key={`${documentId}:${location.key}`} id={documentId} notice={noticeOf(location.state)} />;
  const type = DOCUMENT_TYPES.find((item) => item === documentType);
  if (!type) return <Navigate to="/documents" replace />;
  return <NewDocument key={type} type={type} />;
}
