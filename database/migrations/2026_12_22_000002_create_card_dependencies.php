<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('card_dependencies', function (Blueprint $table): void {
            $table->foreignId('card_id')->constrained('cards')->cascadeOnDelete();
            $table->foreignId('dependency_id')->constrained('cards')->cascadeOnDelete();
            $table->primary(['card_id', 'dependency_id']);
            $table->index('dependency_id');
        });
    }
};
