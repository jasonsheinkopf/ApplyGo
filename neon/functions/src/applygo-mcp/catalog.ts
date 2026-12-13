export const controls = [
  {
    "name": "start_search_run",
    "fields": {
      "person_id": {
        "type": "string"
      },
      "profile_version": {
        "type": "number"
      },
      "summary": {
        "type": "object"
      }
    }
  },
  {
    "name": "complete_search_run",
    "fields": {
      "run_id": {
        "type": "string"
      },
      "status": {
        "type": "string"
      },
      "summary": {
        "type": "object"
      }
    }
  },
  {
    "name": "enqueue_worker_issue",
    "fields": {
      "fingerprint": {
        "type": "string"
      },
      "person_id": {
        "type": "string"
      },
      "issue_type": {
        "type": "string"
      },
      "subject": {
        "type": "string"
      },
      "description": {
        "type": "string"
      },
      "priority": {
        "type": "number"
      },
      "source_worker": {
        "type": "string"
      },
      "entity_type": {
        "type": "string"
      },
      "entity_key": {
        "type": "string"
      },
      "evidence": {
        "type": "object"
      },
      "requires_user_input": {
        "type": "boolean"
      },
      "source_run_kind": {
        "type": "string"
      },
      "source_run_id": {
        "type": "string"
      }
    }
  },
  {
    "name": "claim_worker_issue",
    "fields": {
      "fingerprint": {
        "type": "string"
      },
      "worker_key": {
        "type": "string"
      }
    }
  },
  {
    "name": "record_worker_issue_attempt",
    "fields": {
      "fingerprint": {
        "type": "string"
      },
      "worker_key": {
        "type": "string"
      },
      "outcome": {
        "type": "string"
      },
      "notes": {
        "type": "string"
      },
      "evidence": {
        "type": "object"
      },
      "next_attempt_at": {
        "type": "string"
      },
      "resolution": {
        "type": "object"
      }
    }
  },
  {
    "name": "resolve_worker_issue",
    "fields": {
      "fingerprint": {
        "type": "string"
      },
      "resolution": {
        "type": "object"
      },
      "evidence": {
        "type": "object"
      }
    }
  },
  {
    "name": "upsert_ats_knowledge",
    "fields": {
      "knowledge_key": {
        "type": "string"
      },
      "technique_type": {
        "type": "string"
      },
      "title": {
        "type": "string"
      },
      "guidance": {
        "type": "string"
      },
      "confidence": {
        "type": "string"
      },
      "provider_key": {
        "type": "string"
      },
      "applicability": {
        "type": "object"
      },
      "examples": {
        "type": "array",
        "items": {
          "type": "object"
        }
      },
      "evidence": {
        "type": "object"
      },
      "success_count": {
        "type": "number"
      },
      "failure_count": {
        "type": "number"
      },
      "last_verified_at": {
        "type": "string"
      },
      "created_by_worker": {
        "type": "string"
      }
    }
  },
  {
    "name": "upsert_company_watch",
    "fields": {
      "person_id": {
        "type": "string"
      },
      "canonical_name": {
        "type": "string"
      },
      "normalized_name": {
        "type": "string"
      },
      "website": {
        "type": "string"
      },
      "priority": {
        "type": "number"
      },
      "reason": {
        "type": "string"
      },
      "discovered_via": {
        "type": "string"
      },
      "metadata": {
        "type": "object"
      }
    }
  },
  {
    "name": "upsert_company_job_source",
    "fields": {
      "company_id": {
        "type": "string"
      },
      "normalized_name": {
        "type": "string"
      },
      "canonical_name": {
        "type": "string"
      },
      "provider_key": {
        "type": "string"
      },
      "tenant_key": {
        "type": "string"
      },
      "public_jobs_url": {
        "type": "string"
      },
      "api_endpoint_override": {
        "type": "string"
      },
      "discovery_method": {
        "type": "string"
      },
      "active": {
        "type": "boolean"
      },
      "priority": {
        "type": "number"
      },
      "last_verified_at": {
        "type": "string"
      },
      "last_success_at": {
        "type": "string"
      },
      "last_error": {
        "type": "string"
      },
      "metadata": {
        "type": "object"
      },
      "retrieval_mode": {
        "type": "string"
      },
      "query_defaults": {
        "type": "object"
      }
    }
  },
  {
    "name": "upsert_job_posting",
    "fields": {
      "person_id": {
        "type": "string"
      },
      "company": {
        "type": "string"
      },
      "title": {
        "type": "string"
      },
      "url": {
        "type": "string"
      },
      "job_identity_key": {
        "type": "string"
      },
      "fit_score": {
        "type": "number"
      },
      "company_id": {
        "type": "string"
      },
      "job_source_id": {
        "type": "string"
      },
      "location": {
        "type": "string"
      },
      "source": {
        "type": "string"
      },
      "posted_at": {
        "type": "string"
      },
      "salary_min": {
        "type": "number"
      },
      "salary_max": {
        "type": "number"
      },
      "salary_currency": {
        "type": "string"
      },
      "description": {
        "type": "string"
      },
      "status": {
        "type": "string"
      },
      "notes": {
        "type": "string"
      },
      "external_job_id": {
        "type": "string"
      },
      "discovered_via": {
        "type": "string"
      },
      "first_seen_at": {
        "type": "string"
      },
      "last_seen_at": {
        "type": "string"
      },
      "source_posted_at": {
        "type": "string"
      },
      "source_updated_at": {
        "type": "string"
      },
      "freshness_status": {
        "type": "string"
      },
      "freshness_confidence": {
        "type": "number"
      },
      "repost_suspected": {
        "type": "boolean"
      },
      "freshness_notes": {
        "type": "string"
      },
      "description_snapshot": {
        "type": "object"
      }
    }
  },
  {
    "name": "upsert_funnel_metric",
    "fields": {
      "run_id": {
        "type": "string"
      },
      "stage": {
        "type": "string"
      },
      "candidate_count": {
        "type": "number"
      },
      "reason_breakdown": {
        "type": "object"
      },
      "sample_metadata": {
        "type": "array",
        "items": {
          "type": "object"
        }
      }
    }
  },
  {
    "name": "upsert_candidate_decision",
    "fields": {
      "run_id": {
        "type": "string"
      },
      "job_posting_id": {
        "type": "string"
      },
      "candidate_key": {
        "type": "string"
      },
      "decision": {
        "type": "string"
      },
      "selection_rank": {
        "type": "number"
      },
      "selection_dimensions": {
        "type": "object"
      },
      "decision_reason": {
        "type": "string"
      },
      "metadata": {
        "type": "object"
      }
    }
  },
  {
    "name": "record_search_method",
    "fields": {
      "run_id": {
        "type": "string"
      },
      "method_key": {
        "type": "string"
      },
      "company_job_source_id": {
        "type": "string"
      },
      "candidates_seen": {
        "type": "number"
      },
      "new_jobs": {
        "type": "number"
      },
      "strong_matches": {
        "type": "number"
      },
      "error_count": {
        "type": "number"
      },
      "details": {
        "type": "object"
      }
    }
  }
];

