package com.automarket.vehicles.dto;

import com.automarket.vehicles.model.AdStatus;
import jakarta.validation.constraints.NotNull;

public class StatusUpdateRequest {
    @NotNull
    private AdStatus status;

    public AdStatus getStatus() { return status; }
    public void setStatus(AdStatus status) { this.status = status; }
}
